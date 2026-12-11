import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// Same resolver as the other route tests: the route imports lib files without extensions.
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === 'next/server') return next('next/server.js', context);
  if (/^\\.{1,2}\\//.test(specifier) && !/\\.[cm]?js$/.test(specifier)) {
    try { return await next(specifier + '.js', context); } catch {}
  }
  return next(specifier, context);
}`));

// Made-up stand-ins for the hosting settings; the real values are never in this repository.
process.env.RESEND_API_KEY = 'test-resend-key';
process.env.PORTAL_SUPABASE_URL = 'https://portal-db.example';
process.env.PORTAL_SUPABASE_PUBLISHABLE_KEY = 'test-publishable-key';
delete process.env.LEAD_ALERT_EMAILS;

const { POST } = await import('../app/api/lead/route.js');

function network() {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), body });
    if (String(url).includes('/rpc/website_lead')) return { ok: true, status: 200, json: async () => ({ ok: true, id: 'lead-7', again: false }) };
    if (String(url).startsWith('https://api.resend.com')) return { ok: true, status: 200, json: async () => ({ id: 'email-1' }), text: async () => '' };
    return { ok: false, status: 500, json: async () => ({}), text: async () => '' };
  };
  const emails = () => calls.filter((c) => c.url.startsWith('https://api.resend.com')).map((c) => c.body);
  return {
    brivity: () => emails().find((e) => String(e.to).includes('brivity.com')),
    portal: () => calls.find((c) => c.url.includes('/rpc/website_lead'))?.body,
  };
}
const meta = (html, name) => {
  const raw = (html.match(new RegExp(`<meta name="${name}" content="([^"]*)">`)) || [])[1];
  return raw === undefined ? raw : raw.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
};
const post = (body) => POST(new Request('https://www.thearpergroup.com/api/lead', { method: 'POST', body: JSON.stringify(body) }));

for (const [lang, L] of [['en', 'EN'], ['es', 'ES']]) {
  test(`an owner from the mailed letter (${L}) gets the ARPER Owner Letter ${L} source and the home address`, async () => {
    const net = network();
    const res = await post({ formType: 'owner_letter', lang, name: 'Maria Garcia', phone: '9565550142', address: '1234 Sample Ave, Edinburg' });
    assert.equal(res.status, 200);
    const brivity = net.brivity();
    assert.equal(meta(brivity.html, 'lead_source'), `ARPER Owner Letter ${L}`);
    assert.equal(meta(brivity.html, 'lead_type'), 'Seller');
    assert.equal(meta(brivity.html, 'lead_property_address'), '1234 Sample Ave, Edinburg');
    assert.ok(meta(brivity.html, 'lead_message').includes('owner letter'));
    assert.equal(net.portal().source, `ARPER Owner Letter ${L}`);
  });
}

test('the regular home valuation form keeps its own seller source', async () => {
  const net = network();
  await post({ formType: 'home_valuation', lang: 'en', name: 'Ana Ruiz', email: 'ana@example.com', address: '9 Sample St, McAllen' });
  assert.equal(meta(net.brivity().html, 'lead_source'), 'ARPER Website - Seller EN');
  assert.equal(meta(net.brivity().html, 'lead_property_address'), '9 Sample St, McAllen');
});
