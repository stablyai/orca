// own process, so that waiting steps of the round do not hold it up: node overlay-trace.mjs <overlay file> <Orca's log> <out> <ms>
import { appendFileSync, readFileSync, statSync } from 'node:fs'
const [file, main, out, ms] = process.argv.slice(2), end = Date.now() + Number(ms), say = (m) => appendFileSync(out, `${new Date().toISOString().slice(11, 23)} ${m}\n`)
let last = '', at = statSync(main).size
const look = () => {
  let s; try { s = readFileSync(file, 'utf8') } catch (e) { s = 'NOT READ ' + e.code } let sum = s; try { sum = JSON.stringify(Object.values(JSON.parse(s).servers).map((v) => [v.draftsInitialized, Object.entries(v.byWindow).map(([k, w]) => [k, Object.values(w.drafts ?? {}).map((d) => d.dirtyDraftContent?.length)])])) } catch {}
  say(`sample ${s.length} bytes ${sum}`); if (s !== last) { say('CHANGED ' + s); last = s }
  const b = readFileSync(main); if (b.length > at) { say('ORCA LOG ' + b.subarray(at).toString('utf8').trimEnd()); at = b.length }
  if (Date.now() < end) setTimeout(look, 250)
}
look()
