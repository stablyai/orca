// #85243: wsl.exe killed during an OpenCode text: does the model get the request twice? Stand-in OpenCode, no network
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
const { log } = q
export async function run() {
  const here = join(q.here, 'f41'), out = join(q.tmp, 'f41'), guest = join(q.root, 'out', 'orcad-template', 'guest')
  log('app sha ' + q.sh('git', ['-C', q.root, 'rev-parse', 'HEAD'])); const helper = join(guest, 'orca-guest-helpers'); if (!existsSync(helper)) return log('VERDICT NO RESULT SETUP: no guest program from the Linux job')
  const { mkdirSync, copyFileSync, readFileSync, writeFileSync } = await import('node:fs'); mkdirSync(out, { recursive: true })
  log('build ' + q.sh(process.execPath, [join(here, 'build.mjs'), q.root, out], 300000)); copyFileSync(helper, join(out, 'orca-guest-helpers')); for (const f of ['setup.sh', 'opencode']) writeFileSync(join(out, f), readFileSync(join(here, f), 'utf8').replaceAll('\r\n', '\n'))
  q.hold('qarun'); const said = q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-l', q.wp(join(out, 'setup.sh')), q.wp(out)); log('setup ' + said); const sum = said.match(/^[0-9a-f]{64}$/m)?.[0]; if (!sum) return log('VERDICT NO RESULT SETUP: no checksum')
  process.env.F41_SHA256 = sum; process.env.F41_DISTRO = 'qarun'
  const drive = (...a) => { const r = q.sh(process.execPath, [join(out, 'driver.cjs'), '/var/tmp/f41', ...a], 540000); log(`DRIVER ${a.join(' ')}\n${r}`); return r }
  const control = drive('5', '1', 'none'), ok = /^5 \{"killed":false,"pid":\w+,"marker":true,"spawned":1,"req":1,"ok":true\}$/m.test(control); log(`VERDICT ${ok ? 'PASS' : 'NO RESULT'} control: 5 texts, each sent once`); if (!ok) return
  for (const [max, min] of [['1500', '0'], ['3000', '1500'], ['800', '300'], ['6000', '3000']]) { const r = drive('200', '4', 'kill', max, min), twice = [...r.matchAll(/^(\d+) \{[^\n]*"req":(\d+)/gm)].filter((m) => Number(m[2]) > 1).reduce((n, m) => n + Number(m[1]), 0); log(/^TALLY/m.test(r) ? `VERDICT ${twice ? 'FAIL' : 'PASS'} killed at ${min} to ${max} ms: ${twice} of 200 sent twice` : `VERDICT NO RESULT killed at ${min} to ${max} ms: no tally`) }
}
