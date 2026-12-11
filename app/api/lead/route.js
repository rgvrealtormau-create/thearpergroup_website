// Website leads -> sphere nurture Google Sheet + Brivity lead-parsing email.
// Runs alongside the existing Web3Forms/Gmail notification (unaffected by this route).

import { NextResponse } from 'next/server';
import { appendLeadRow } from '../../../lib/googleSheets';
import { sendBrivityEmail } from '../../../lib/brivity';
import { VITTORIA_MODEL_HOME_AGENTS, parseVittoriaLotParams } from '../../../lib/site';
import { sendVittoriaWelcomeEmail, sendVittoriaLeadAlert } from '../../../lib/vittoriaEmail';
import { getFeaturedListings, inquiryOptions } from '../../../lib/listings';
import { sendToPortal, sendNewLeadAlert, sendHeldLeadAlert } from '../../../lib/portalLeads';
import { screenPitch, SCREENED_FORMS } from '../../../lib/spamScreen';
import { META_AD_FORMS, metaAdSource, metaAdAnswers } from '../../../lib/metaLeadAds';
import { sendNorthParkLeadAlert } from '../../../lib/northParkEmail';
import { classifyListingLead, sendListingIntroEmail, sendListingLeadAlert, listingNote } from '../../../lib/metaListingLeads';
import { nextTextingWindow, chicagoLabel } from '../../../lib/textingHours';

export const runtime = 'nodejs';

const LANGUAGE_LABEL = { en: 'English', es: 'Spanish' };
import { BUILDHERE_INVENTORY_URL as CEDAR_RIDGE_INVENTORY_URL, publicCedarRidgeInventory } from '../../../lib/cedar-ridge-inventory';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function money(value) {
  if (value == null) return null;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
}

async function getCurrentCedarRidgeLot(lotId) {
  if (!UUID_RE.test(lotId || '')) return null;
  try {
    const response = await fetch(CEDAR_RIDGE_INVENTORY_URL, { cache: 'no-store' });
    if (!response.ok) return null;
    const inventory = publicCedarRidgeInventory(await response.json());
    return inventory.lots?.find((lot) => lot.id === lotId) || null;
  } catch {
    return null;
  }
}

// Every soft-capture form on the site shares this shape (name + phone, optional
// email/detail) except home_valuation, which is handled separately below.
const FORM_META = {
  home_valuation: { label: 'Website — Home Valuation', note: 'Home valuation request' },
  owner_letter: { label: 'Mail — Owner letter', note: 'Home value request from the mailed owner letter (QR code)' },
  mortgage_calculator: { label: 'Website — Mortgage Calculator', note: 'Mortgage calculator inquiry' },
  flip_calculator: { label: 'Website — Flip Calculator', note: 'Flip calculator inquiry' },
  closing_cost_estimator: { label: 'Website — Closing Cost Estimator', note: 'Closing cost estimator inquiry' },
  investment_property_calculator: { label: 'Website — Investment Property Calculator', note: 'Investment property calculator inquiry' },
  title_policy_calculator: { label: 'Website — Title Policy Calculator', note: 'Title policy calculator inquiry' },
  seller_net_proceeds_calculator: { label: 'Website — Seller Net Proceeds Calculator', note: 'Seller net proceeds calculator inquiry' },
  sell_buy_keep_calculator: { label: 'Website — Sell/Buy/Keep Calculator', note: 'Sell first / buy first / keep it calculator inquiry' },
  cedar_ridge_reserve: { label: 'Website — Cedar Ridge Reserve', note: 'Cedar Ridge Reserve inquiry' },
  vittoria: { label: 'Website — Vittoria', note: 'Vittoria townhomes inquiry' },
  vittoria_meta_ad: { label: 'Meta Ad — Vittoria', note: 'Vittoria pre-sale Meta lead ad' },
  northpark_meta_ad: { label: 'Meta Ad — North Park fourplex', note: 'North Park fourplex Meta lead ad (11501 N 25th St)' },
  listing_meta_ad: { label: 'Meta Ad — Listing', note: 'Meta listing lead ad' },
  vittoria_model_home: { label: 'Website — Vittoria model home', note: 'Vittoria model home check-in' },
  vittoria_brochure: { label: 'Website — Vittoria brochure', note: 'Vittoria brochure download' },
  vittoria_agent: { label: 'Website — Vittoria co-op agent', note: 'Agent downloaded the Vittoria brochure for a client' },
  featured_listings: { label: 'Website — Featured Listings', note: 'Featured listings inquiry' },
  contact: { label: 'Website — Contact form', note: 'Contact form' },
};

// The contact form asks whether the visitor is buying, selling, both or something else.
// Only these values are kept (this endpoint is public); a seller goes in as a seller lead.
const CONTACT_INTERESTS = { buying: 'Buying', selling: 'Selling', both: 'Buying and selling', other: 'Something else' };
const contactInterest = (value) => (Object.hasOwn(CONTACT_INTERESTS, value) ? value : null);

// The Featured listings form sends the id of the listing the visitor picked. It is
// looked up against what the page itself is showing (this endpoint is public), so only
// a real listing name ever reaches the sheet and Brivity. If the portal cannot be
// reached the lead is still saved, just without the listing's name in the note.
async function featuredListingLabel(slug) {
  if (typeof slug !== 'string') return null;
  let cards = [];
  try { cards = await getFeaturedListings(); } catch { /* communities can still be matched */ }
  return inquiryOptions('en', cards).find((option) => option.slug === slug)?.labelEn || null;
}

const SELLER_FORMS = new Set(['home_valuation', 'owner_letter', 'seller_net_proceeds_calculator']);

// Forms that ask for the home's address and pass it to Brivity as the property address.
const ADDRESS_FORMS = new Set(['home_valuation', 'owner_letter']);

// The calculators an investor uses start the Investor plan in Brivity.
const INVESTOR_FORMS = new Set(['investment_property_calculator', 'flip_calculator']);

// Vittoria's website forms ask "When are you hoping to move?" (required; not the co-op agent
// form). Only these answers are kept (this endpoint is public). They are written in the lead's
// language in the Brivity note, where the 7 pm Brivity run reads the timeline to move an Intro
// lead to Hot, Warm or Nurture, so the wording must stay exactly as it is here.
const TIMELINE_FORMS = new Set(['vittoria', 'vittoria_model_home', 'vittoria_brochure']);
const MOVE_TIMELINE = {
  en: { question: 'when are you hoping to move', next_30_days: 'In the next 30 days', '1_3_months': 'In 1-3 months', just_looking: 'Just looking' },
  es: { question: '¿cuándo te gustaría mudarte', next_30_days: 'En los próximos 30 días', '1_3_months': 'En 1 a 3 meses', just_looking: 'Solo estoy viendo' },
};
function moveTimelineAnswer(formType, value, lang) {
  if (!TIMELINE_FORMS.has(formType) || !['next_30_days', '1_3_months', 'just_looking'].includes(value)) return null;
  const words = MOVE_TIMELINE[lang === 'es' ? 'es' : 'en'];
  return { answer: words[value], note: `${words.question}: ${words[value]}` };
}

// Inquiries about a specific listing or lot (not calculator users) get their own plan.
const LISTING_FORMS = new Set(['featured_listings', 'cedar_ridge_reserve']);

// The Brivity source for a website lead. Must match a source in Brivity > Settings > Sources
// exactly, or Brivity leaves the source blank and no auto plan starts.
function brivitySource({ formType, lang, isVittoria, isCoopAgent, referral, listingLead, isSeller }) {
  const L = lang === 'es' ? 'ES' : 'EN';
  if (isCoopAgent) return 'ARPER Website - Co-op Agent';
  if (listingLead) return listingLead.source;
  const metaAd = metaAdSource(formType, lang);
  if (metaAd) return metaAd;
  // Owners who scanned the QR code on the mailed owner letter start their own plan.
  if (formType === 'owner_letter') return `ARPER Owner Letter ${L}`;
  if (isVittoria) return referral ? `ARPER Website - Vittoria Visited ${L}` : `ARPER Website - Vittoria ${L}`;
  if (isSeller) return `ARPER Website - Seller ${L}`;
  if (LISTING_FORMS.has(formType)) return `ARPER Website - Listing Inquiry ${L}`;
  if (INVESTOR_FORMS.has(formType)) return `ARPER Website - Investor ${L}`;
  return `ARPER Website - Buyer ${L}`;
}

function splitName(name) {
  const trimmed = (name || '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return { firstName: '', lastName: '' };
  const parts = trimmed.split(' ');
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
  }

  const { formType, lang, name, email, phone, address, detail, lotId, referralAgent, buyerAgent, lot, community, subject, listing, campaign, interest, moveTimeline, botcheck } = body || {};
  // The hidden honeypot box every form carries: a person never ticks it, a bot filling every
  // field does. Answered like a success so the bot learns nothing, and nothing is kept.
  if (botcheck) return NextResponse.json({ ok: true });
  const contactWants = formType === 'contact' ? contactInterest(interest) : null;
  // Home valuation and seller net proceeds are seller forms; on the contact form, the visitor says.
  const isSeller = SELLER_FORMS.has(formType) || contactWants === 'selling';
  // A listing's Meta lead ad: its answers pick the Hot, Nurture or Agent plan in Brivity.
  const listingLead = formType === 'listing_meta_ad' ? classifyListingLead({ campaign, detail, lang }) : null;
  const featuredListing = formType === 'featured_listings' ? await featuredListingLabel(listing) : null;
  // Only credit agents on the model-home roster, so the referral column stays clean.
  const referral = VITTORIA_MODEL_HOME_AGENTS.includes(referralAgent) ? referralAgent : null;
  // Re-validate the BuildHere lot fields server-side too (this endpoint is public and could
  // be called directly), and only for the public Vittoria form — never the check-in flow.
  const vittoriaLot = formType === 'vittoria' ? parseVittoriaLotParams({ lot, lotId, community, subject }) : null;

  if (!name || (!email && !phone)) {
    return NextResponse.json({ ok: false, error: 'Missing name or contact info' }, { status: 400 });
  }

  const { firstName, lastName } = splitName(name);
  const submittedAt = new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' });

  const baseMeta = FORM_META[formType] || FORM_META.home_valuation;
  const listingName = listingLead ? (listingLead.config?.name || `unknown campaign ${campaign || '(none)'}`) : null;
  const meta = listingLead
    ? { label: `Meta Ad — ${listingName}${listingLead.rental ? ' rental' : ''}`, note: listingNote({ ...listingLead, campaign }) }
    : baseMeta;
  const selectedLot = formType === 'cedar_ridge_reserve' ? await getCurrentCedarRidgeLot(lotId) : null;
  const lotAttribution = selectedLot
    ? `Lot ${selectedLot.lot_number}${selectedLot.phase ? ` · Phase ${selectedLot.phase}` : ''}${selectedLot.public_status ? ` · ${selectedLot.public_status}` : ''}${selectedLot.price != null ? ` · ${money(selectedLot.price)}` : ''} · UUID ${selectedLot.id}`
    : null;
  const baseBrivityNote = ADDRESS_FORMS.has(formType) && address
    ? `${meta.note} — ${address}`
    : featuredListing
      ? `${meta.note} — ${featuredListing}`
      : contactWants
        ? `${meta.note} — ${CONTACT_INTERESTS[contactWants]}`
        : meta.note;
  const withLot = lotAttribution ? `${baseBrivityNote} — ${lotAttribution}` : baseBrivityNote;
  const withReferral = referral ? `${withLot} — referred by ${referral} (Alliance)` : withLot;
  const brivityNote = buyerAgent ? `${withReferral} — buyer's agent: ${buyerAgent}` : withReferral;
  // The Vittoria forms' move timeline, in the lead's language: Brivity, the sheet, the portal
  // and the team alert all get it.
  const moveAnswer = moveTimelineAnswer(formType, moveTimeline, lang);
  const timeline = moveAnswer?.note || null;
  const brivityNoteWithLang = lang ? `${brivityNote} (${String(lang).toUpperCase()})` : brivityNote;

  // Brivity's note excludes `detail` (unlike the Sheet, which appends it below), so
  // Vittoria's BuildHere lot attribution is added here from the validated structured
  // fields to make sure it actually reaches Brivity too.
  const vittoriaAttribution = vittoriaLot
    ? `${vittoriaLot.community}${vittoriaLot.lot ? ` · Lot ${vittoriaLot.lot}` : ''}${vittoriaLot.lotId ? ` · UUID ${vittoriaLot.lotId}` : ''} · Subject: ${vittoriaLot.subject}`
    : null;
  const brivityEmailNote = vittoriaAttribution ? `${brivityNoteWithLang} — ${vittoriaAttribution}` : brivityNoteWithLang;
  // Meta lead-ad answers (timeline, agent, lender, call time) are short and worth having in Brivity too.
  const metaAnswers = META_AD_FORMS.has(formType) ? metaAdAnswers(formType, detail) : '';
  const brivityNoteFinal = [brivityEmailNote, metaAnswers, timeline].filter(Boolean).join(' — ');

  // A message that reads like a sales pitch (business funding, SEO and the like) is held: the
  // team gets it by email, marked as possible spam, and nothing goes to Brivity, the portal or
  // the sheet, so no buyer plan starts. The visitor sees the usual thank-you either way.
  const pitch = SCREENED_FORMS.has(formType) ? screenPitch(detail) : null;
  if (pitch) {
    const source = brivitySource({ formType, lang, isVittoria: false, isCoopAgent: false, referral: null, listingLead: null, isSeller });
    try {
      await sendHeldLeadAlert({ name, phone, email, lang, source, message: detail, submittedAt, reason: pitch.reason });
    } catch (error) {
      console.error('[api/lead] held-lead alert failed:', error);
    }
    console.log('[api/lead] held as possible spam:', formType, pitch.reason);
    return NextResponse.json({ ok: true });
  }

  const sheetNote = timeline ? `${brivityNote} — ${timeline}` : brivityNote;
  const sheetNotes = detail
    ? `${sheetNote} — submitted ${submittedAt} CT\nBuyer message: ${detail}`
    : `${sheetNote} — submitted ${submittedAt} CT`;

  const howIKnowThem = referral ? `${meta.label} — referred by ${referral}` : meta.label;

  // Column order matches the live "Sphere Nurture Database" sheet header row:
  // Name, Contact Type, How I Know Them, Phone, Email, Preferred Channel, Language,
  // Home Purchase/Sale Date, Birthday, Kids, Work, Interests, Last Contacted, Notes, Synced, ListingID
  const sheetRow = [
    name,
    formType === 'vittoria_agent' ? 'Referral Partner' : 'Active Lead',
    howIKnowThem,
    phone || '',
    email || '',
    '',
    LANGUAGE_LABEL[lang] || '',
    '',
    '',
    '',
    '',
    address || '',
    '',
    sheetNotes,
    '',
    '',
  ];

  // Vittoria buyers who leave an email get an automatic welcome email with the page link.
  const isVittoria = ['vittoria', 'vittoria_model_home', 'vittoria_brochure', 'vittoria_agent', 'vittoria_meta_ad'].includes(formType);
  // An agent downloading the brochure for a client is a co-op contact, not a buyer: no
  // buyer welcome email, no lead type, and a source no buyer plan starts on.
  const isCoopAgent = formType === 'vittoria_agent';
  const wantsWelcome = isVittoria && !isCoopAgent && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '');

  // The exact Brivity source, used for Brivity and for the portal's leads inbox alike.
  const source = brivitySource({ formType, lang, isVittoria, isCoopAgent, referral, listingLead, isSeller });
  // Outside texting hours the Brivity email waits for the next window (lib/textingHours.js);
  // the portal says when it will arrive, so no one adds the lead to Brivity by hand meanwhile.
  const now = new Date();
  const brivityAt = nextTextingWindow(now);
  const brivityWait = brivityAt ? `\n\nReaches Brivity ${chicagoLabel(brivityAt)} CT (held until texting hours).` : '';
  // The portal gets what Brivity gets, plus the visitor's own words when they wrote any.
  const portalMessage = (detail && !META_AD_FORMS.has(formType) ? `${brivityNoteFinal}\n\n${detail}` : brivityNoteFinal) + brivityWait;
  const listingId = typeof listing === 'string' && UUID_RE.test(listing) ? listing : (listingLead?.config?.listingId || null);

  const [sheetResult, emailResult, welcomeResult, alertResult, portalResult, introResult] = await Promise.allSettled([
    appendLeadRow(sheetRow),
    sendBrivityEmail({
      firstName, lastName, email, phone, note: brivityNoteFinal,
      type: isCoopAgent ? null : isSeller ? 'Seller' : listingLead?.rental ? 'Tenant' : 'Buyer',
      // Brivity only keeps a lead's source when it matches a source in Brivity exactly, and
      // each ARPER source (with its language) starts its own ARPER auto plan.
      source,
      propertyAddress: ADDRESS_FORMS.has(formType) ? address : undefined,
      now,
    }),
    wantsWelcome ? sendVittoriaWelcomeEmail({ to: email, name, lang, referralAgent: referral }) : Promise.resolve(null),
    isVittoria
      ? sendVittoriaLeadAlert({ name, phone, email, lang, source: meta.label, referralAgent: referral, buyerAgent, moveTimeline: moveAnswer?.answer || null, detail, submittedAt })
      : Promise.resolve(null),
    // The portal's shared leads inbox (Mauricio and Pam), the moment the lead comes in.
    sendToPortal({ name, phone, email, lang, source, message: portalMessage, listing: listingId }),
    // The listing intro email (details + tour, or showing info for a buyer with an agent).
    listingLead ? sendListingIntroEmail({ to: email, config: listingLead.config, track: listingLead.track, lang, name }) : Promise.resolve(null),
  ]);
  if (portalResult.status === 'rejected' || portalResult.value?.error) console.error('[api/lead] portal inbox failed:', portalResult.reason || portalResult.value);
  // Every lead that has no alert of its own (Vittoria and its Meta ad do) emails the team, with a
  // button to the lead in the portal. A second form from the same person the same day does not.
  // The North Park Meta ad gets its own alert, with the call time and every answer from the form.
  const inPortal = portalResult.status === 'fulfilled' ? portalResult.value : null;
  if (introResult.status === 'rejected') console.error('[api/lead] listing intro email failed:', introResult.reason);
  if (listingLead && !inPortal?.test) {
    // Sent even for a repeat form: the plan and the note may differ from the first time.
    try {
      await sendListingLeadAlert({ name, phone, email, lang, source, detail, track: listingLead.track, config: listingLead.config, campaign, portalId: inPortal?.id || null, submittedAt });
    } catch (error) {
      console.error('[api/lead] listing alert failed:', error);
    }
  } else if (formType === 'northpark_meta_ad' && !inPortal?.again && !inPortal?.test) {
    try {
      await sendNorthParkLeadAlert({ name, phone, email, lang, source, detail, portalId: inPortal?.id || null, submittedAt });
    } catch (error) {
      console.error('[api/lead] North Park alert failed:', error);
    }
  } else if (!isVittoria && formType !== 'northpark_meta_ad' && !inPortal?.again && !inPortal?.test) {
    try {
      await sendNewLeadAlert({ name, phone, email, lang, source, message: portalMessage, portalId: inPortal?.id || null, submittedAt });
    } catch (error) {
      console.error('[api/lead] new-lead alert failed:', error);
    }
  }
  if (welcomeResult.status === 'rejected') console.error('[api/lead] Vittoria welcome email failed:', welcomeResult.reason);
  if (alertResult.status === 'rejected') console.error('[api/lead] Vittoria lead alert failed:', alertResult.reason);
  else if (isVittoria) console.log('[api/lead] Vittoria lead alert sent; brivity:', emailResult.status, 'sheet:', sheetResult.status);

  const sheetOk = sheetResult.status === 'fulfilled';
  const emailOk = emailResult.status === 'fulfilled';
  if (!sheetOk) console.error('[api/lead] sheet append failed:', sheetResult.reason);
  if (!emailOk) console.error('[api/lead] Brivity email failed:', emailResult.reason);

  return NextResponse.json(
    { ok: sheetOk || emailOk, sheet: sheetOk, email: emailOk },
    { status: sheetOk || emailOk ? 200 : 502 }
  );
}
