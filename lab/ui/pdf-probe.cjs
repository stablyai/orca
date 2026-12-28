// Runs the installed PDF worker, the way the server does, on a made-up two-page PDF.
const { Worker } = require('node:worker_threads')
const objects = [
  '<</Type/Catalog/Pages 2 0 R>>',
  '<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>',
  '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 5 0 R/Resources<</Font<</F1 7 0 R>>>>>>',
  '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 6 0 R/Resources<</Font<</F1 7 0 R>>>>>>',
  ...['quarterly zebra report', 'second page heron'].map((t) => {
    const s = `BT /F1 12 Tf 20 100 Td (${t}) Tj ET`
    return `<</Length ${s.length}>>\nstream\n${s}\nendstream`
  }),
  '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'
]
let pdf = '%PDF-1.4\n'
const at = objects.map((o, i) => {
  const here = pdf.length
  pdf += `${i + 1} 0 obj\n${o}\nendobj\n`
  return here
})
const xref = pdf.length
pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`
const worker = new Worker(process.argv[2], { name: 'orca-google-pdf-text' })
const done = (text, code) => {
  console.log(text)
  process.exit(code)
}
worker.on('error', (e) => done(`error ${e.message}`, 1))
worker.on('message', (m) => {
  if (m && m.id === 1) {
    done(JSON.stringify({ ...m, runtime: process.versions.bun ? 'bun' : 'node' }), 0)
  }
})
worker.postMessage({ id: 1, data: new Uint8Array(Buffer.from(pdf, 'latin1')) })
setTimeout(() => done('timeout', 1), 20000)
