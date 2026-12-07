import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === 'next/server') return next('next/server.js', context);
  if (/^\\.{1,2}\\//.test(specifier) && !/\\.[cm]?js$/.test(specifier)) {
    try { return await next(specifier + '.js', context); } catch {}
  }
  return next(specifier, context);
}`));

process.env.RESEND_API_KEY = 'test-resend-key';
process.env.PORTAL_SUPABASE_URL = 'https://portal-db.example';
process.env.PORTAL_SUPABASE_PUBLISHABLE_KEY = 'test-publishable-key';
delete process.env.LEAD_ALERT_EMAILS;

const { POST } = await import('../app/api/lead/route.js');
const { rentalTrack, buyerInterest } = await import('../lib/metaListingLeads.js');

const CAMPAIGN = 'rental-10231-n-13th';
const answers = (o) => Object.entries(o).map(([k, v]) => `${k}: ${v}`).join('; ');
const EN = (o = {}) => answers({ 'move-in': 'January 2027', income: 'Yes', pets: 'Yes, dog', 'buyer interest': 'No', consent: 'Yes', ...o });
const ES = (o = {}) => answers({ 'move-in': 'Enero 2027', income: 'Sí', pets: 'No', 'buyer interest': 'No', consent: 'Sí', ...o });

function network() {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), body });
    if (String(url).includes('/rpc/website_lead')) return { ok: true, status: 200, json: async () => ({ ok: true, id: 'lead-9', again: false }) };
    if (String(url).startsWith('https://api.resend.com')) return { ok: true, status: 200, json: async () => ({ id: 'email-1' }), text: async () => '' };
    return { ok: false, status: 500, json: async () => ({}), text: async () => '' };
  };
  const emails = () => calls.filter((c) => c.url.startsWith('https://api.resend.com')).map((c) => c.body);
  return {
    brivity: () => emails().find((e) => String(e.to).includes('brivity.com')),
    intro: () => emails().find((e) => Array.isArray(e.to) && e.to.length === 1 && !String(e.to[0]).includes('brivity.com') && !/rgvrealtormau/.test(e.to[0])),
    alerts: () => emails().filter((e) => Array.isArray(e.to) && e.to.includes('rgvrealtormau@gmail.com')),
  };
}
const meta = (html, name) => {
  const raw = (html.match(new RegExp(`<meta name="${name}" content="([^"]*)">`)) || [])[1];
  return raw === undefined ? raw : raw.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
};
const post = (body) => POST(new Request('https://www.thearpergroup.com/api/lead', { method: 'POST', body: JSON.stringify(body) }));

test('rental routing: Hot only for a Jan/Feb move-in with income Yes', () => {
  assert.equal(rentalTrack(EN()), 'hot');
  assert.equal(rentalTrack(EN({ 'move-in': 'February 2027' })), 'hot');
  assert.equal(rentalTrack(EN({ 'move-in': 'march_2027_or_later' })), 'nurture');
  assert.equal(rentalTrack(EN({ income: 'No' })), 'nurture');
  assert.equal(rentalTrack(EN({ income: 'Prefer to discuss' })), 'nurture');
  assert.equal(rentalTrack(EN({ consent: 'No' })), 'no_consent');
  assert.equal(rentalTrack(ES({ 'move-in': 'Febrero 2027' })), 'hot');
  assert.equal(rentalTrack(ES({ 'move-in': 'Marzo 2027 o después' })), 'nurture');
  assert.equal(rentalTrack(ES({ income: 'Prefiero platicarlo' })), 'nurture');
  // Meta's own question text as labels
  assert.equal(rentalTrack(answers({
    'When would you like to move in?': 'January 2027',
    'Is your household income at least $5,700/mo (3x rent)?': 'Yes',
    'Would you consider buying this home or a similar one if the payment were about the same?': 'No',
    'I agree to be contacted by call or text': 'Yes',
  })), 'hot');
});

test('buyer interest: yes, maybe, no', () => {
  assert.equal(buyerInterest(EN({ 'buyer interest': 'Yes' })), 'yes');
  assert.equal(buyerInterest(EN({ 'buyer interest': 'Maybe' })), 'maybe');
  assert.equal(buyerInterest(ES({ 'buyer interest': 'Tal vez' })), 'maybe');
  assert.equal(buyerInterest(EN()), 'no');
  assert.equal(buyerInterest(answers({ consent: 'Yes' })), null);
});

test('a Hot rental lead: rental source, Tenant type, consult flag in the note, no intro email', async () => {
  const net = network();
  const res = await post({ formType: 'listing_meta_ad', campaign: CAMPAIGN, lang: 'en', name: 'Ana Garza', email: 'ana@example.com', phone: '(956) 555-0100', detail: EN({ 'buyer interest': 'Maybe' }) });
  assert.equal(res.status, 200);
  const brivity = net.brivity();
  assert.equal(meta(brivity.html, 'lead_source'), 'ARPER Meta Rental 13th - Hot EN');
  assert.equal(meta(brivity.html, 'lead_type'), 'Tenant');
  const note = meta(brivity.html, 'lead_message');
  assert.ok(note.startsWith('10231 N 13th St rental Meta lead ad — plan: Hot — BUYER INTEREST: Maybe → offer buyer consult with Angela Salazar (Mortgage Pros RGV) (EN) — move-in: January 2027;'), note);
  assert.equal(net.intro(), undefined, 'the Brivity plan sends the Day-0 email');
  const alert = net.alerts()[0];
  assert.equal(alert.subject, 'New 10231 N 13th St rental lead (Hot): Ana Garza');
  assert.ok(alert.text.startsWith('Hot rental plan'));
  assert.ok(alert.text.includes('Buyer interest: Maybe → offer a consult with Angela Salazar'));
  assert.ok(!alert.text.includes('Lender for intros'));
});

test('a Spanish Nurture rental lead with no buyer interest', async () => {
  const net = network();
  await post({ formType: 'listing_meta_ad', campaign: CAMPAIGN, lang: 'es', name: 'Luis Peña', email: 'luis@example.com', phone: '9565550101', detail: ES({ 'move-in': 'Marzo 2027 o después' }) });
  const brivity = net.brivity();
  assert.equal(meta(brivity.html, 'lead_source'), 'ARPER Meta Rental 13th - Nurture ES');
  assert.ok(meta(brivity.html, 'lead_message').startsWith('10231 N 13th St rental Meta lead ad — plan: Nurture — Buyer interest: No (ES)'));
  assert.ok(net.alerts()[0].text.startsWith('Nurture rental plan'));
});

test('a rental lead without consent: No Consent source, no call link', async () => {
  const net = network();
  await post({ formType: 'listing_meta_ad', campaign: CAMPAIGN, lang: 'en', name: 'Joe Smith', email: 'joe@example.com', phone: '9565550103', detail: EN({ consent: 'No' }) });
  assert.equal(meta(net.brivity().html, 'lead_source'), 'ARPER Meta Rental 13th - No Consent EN');
  const alert = net.alerts()[0];
  assert.ok(alert.text.startsWith('No call/text consent'));
  assert.ok(!alert.html.includes('tel:'));
});
