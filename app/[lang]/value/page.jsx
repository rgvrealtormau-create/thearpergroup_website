import { ownerLetter } from '../../../lib/content';
import { ValuationForm } from '../../../components/site';

// Opened by the QR code on the mailed owner letter (www.thearpergroup.com/value and /valor).
// Its form files the owner in Brivity as "ARPER Owner Letter EN/ES", which starts that plan.
export async function generateMetadata({ params }) {
  const c = ownerLetter[params.lang];
  return { title: c.metaTitle, robots: { index: false, follow: false } };
}

export default function OwnerLetterValue({ params }) {
  const c = ownerLetter[params.lang];
  return (
    <section className="wrap py-16 md:py-24">
      <div className="grid gap-12 md:grid-cols-2">
        <div>
          <h1 className="text-4xl md:text-5xl italic">{c.title}</h1>
          <p className="mt-5 max-w-md text-lg text-ink/80">{c.lede}</p>
          <div className="mt-10 max-w-md border-l-2 border-gold pl-5">
            <h2 className="text-xl md:text-2xl">{c.listTitle}</h2>
            <p className="mt-2 text-ink/80">{c.listBody}</p>
          </div>
        </div>
        <div>
          <ValuationForm lang={params.lang} copy={c} formType="owner_letter" />
        </div>
      </div>
    </section>
  );
}
