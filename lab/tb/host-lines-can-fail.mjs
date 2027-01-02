// node host-lines-can-fail.mjs FILE.json.gz...: real records must read whole, and the same record with a line doubled or taken out must be reported.
import * as fs from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { hostLines } from './host-lines.mjs'
let bad = 0
for (const f of process.argv.slice(2)) {
  const rows = JSON.parse(gunzipSync(fs.readFileSync(f))),
    { goneAll, ...real } = hostLines(rows, true),
    mid = [...Array(real.last + 1).keys()].find((n) => n >= real.last / 2 && !goneAll.has(n)),
    change = (to) => {
      const own = rows.filter((x) => x[2] === real.id),
        text = Buffer.concat(own.map((x) => Buffer.from(x[3], 'base64'))).toString('latin1'),
        // The text, not the same words in a title.
        // oxlint-disable-next-line no-control-regex
        bare = text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, (x) => ' '.repeat(x.length)),
        at = bare.indexOf(`N ${mid} .`),
        cut = text.slice(at, at + `N ${mid} .`.length)
      return hostLines([
        [
          0,
          0,
          real.id,
          Buffer.from(text.slice(0, at) + to(cut) + text.slice(at + cut.length), 'latin1').toString(
            'base64'
          )
        ]
      ])
    },
    doubled = change((x) => `${x}\r\n${x}`),
    short = change(() => ''),
    ok =
      real.lines > 1 &&
      real.twice === 0 &&
      real.terminals === 1 &&
      doubled.twice === 1 &&
      doubled.where[0][0] === mid &&
      doubled.missing === real.missing &&
      short.missing === real.missing + 1 &&
      short.twice === 0
  bad += !ok
  console.log(
    `${ok ? 'ok ' : 'BAD'} ${f.split('/').at(-1)}: terminal ${real.id}, lines ${real.lines} of ${real.last}, twice ${real.twice}, missing ${real.missing}; line ${mid} doubled: twice ${doubled.twice}; taken out: missing ${short.missing}`
  )
}
process.exit(bad || process.argv.length < 3 ? 1 : 0)
