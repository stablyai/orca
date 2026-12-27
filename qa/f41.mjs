// #85243: wsl.exe killed during an OpenCode text: does the model get the request twice? Stand-in OpenCode, no network
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
const { log } = q
export async function run(short = false) {
  const here = join(q.here, 'f41'), out = join(q.tmp, 'f41'), guest = join(q.root, 'out', 'orcad-template', 'guest')
  log('app sha ' + q.sh('git', ['-C', q.root, 'rev-parse', 'HEAD'])); const helper = join(guest, 'orca-guest-helpers'); if (!existsSync(helper)) return log('VERDICT NO RESULT SETUP: no guest program from the Linux job')
  const { mkdirSync, copyFileSync, readFileSync, writeFileSync } = await import('node:fs'); mkdirSync(out, { recursive: true })
  log('build ' + q.sh(process.execPath, [join(here, 'build.mjs'), q.root, out], 300000)); copyFileSync(helper, join(out, 'orca-guest-helpers')); for (const f of ['setup.sh', 'opencode', 'helper.js', 'rc.sh']) writeFileSync(join(out, f), readFileSync(join(here, f), 'utf8').replaceAll('\r\n', '\n'))
  q.hold('qarun'); const said = q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-l', q.wp(join(out, 'setup.sh')), q.wp(out)); log('setup ' + said); const sum = said.match(/^[0-9a-f]{64}$/m)?.[0]; if (!sum) return log('VERDICT NO RESULT SETUP: no checksum')
  process.env.F41_SHA256 = sum; process.env.F41_SUSPEND = join(here, 'suspend.ps1'); process.env.F41_DISTRO = 'qarun'
  const drive = (...a) => { const r = q.sh(process.execPath, [join(out, 'driver.cjs'), '/var/tmp/f41', ...a.map(String)], 580000); log(`DRIVER ${a.join(' ')}\n${r}`); const m = r.match(/^SUM (\{.*\})$/m); return { r, sum: m ? JSON.parse(m[1]) : null } }
  const isFix = existsSync(join(q.root, 'src/shared/runtime/guest-run-claim.ts')); log('HAS THE CLAIM ' + isFix)
  const total = {}
  const judge = (what, d, needsHit = true) => {
    if (!d.sum) return log(`VERDICT NO RESULT ${what}: no tally`)
    for (const [k, v] of Object.entries(d.sum)) total[k] = (total[k] ?? 0) + v
    const s = d.sum, say = `sent 0/1/2: ${s.sent0}/${s.sent1}/${s.sent2}, text ${s.text}, error ${s.error}, error with nothing sent ${s.errorNothingSent}, hit ${s.hit} of ${s.n}, mark written ${s.markWritten}`
    log(`VERDICT ${s.sent2 ? 'FAIL' : needsHit && !s.hit ? 'NO RESULT' : 'PASS'} ${what}: ${say}`)
  }
  const plain = drive(12, 4, 'none'), att = drive(12, 4, 'none', 0, 0, 'attach')
  for (const [what, d] of [['own server', plain], ['--attach', att]]) { const ok = d.sum && d.sum.sent1 === 12 && d.sum.text === 12 && d.sum.viaNode === 0; log(`VERDICT ${ok ? 'PASS' : 'NO RESULT'} control ${what}: 12 texts, each sent once by the guest program`); if (d.sum && isFix) log(`VERDICT ${d.sum.markWritten === 12 ? 'PASS' : 'FAIL'} mark written before the prompt, ${what}: ${d.sum.markWritten} of 12`); if (!ok) return }
  const req = Number(plain.r.match(/REQ-AFTER-PID \[\d+,(\d+)/)?.[1] ?? NaN); log('REQUEST AFTER PID LINE ' + req + ' ms')
  if (!(req > 0)) return log('VERDICT NO RESULT: no time of the prompt')
  const rc = (which) => log('BASHRC ' + q.wsl('-d', 'qarun', '-u', 'u', '--exec', 'bash', '--noprofile', q.wp(join(out, 'rc.sh')), which))
  if (short === 'out') {
    judge('stdout closed at 0 to 1.5 s', drive(100, 5, 'close', 1500, 0))
    judge('wsl.exe suspended at the pid line, Orca ends it after its 2 s', drive(60, 5, 'suspend'))
    judge('output held after the pid line, Orca ends it after its 2 s', drive(60, 5, 'silentpid', 20000), false)
    judge('output held from the start, wsl.exe killed after 4 s, model still answering', drive(60, 5, 'silent', 4000))
    rc('null'); judge('.bashrc with "exec >/dev/null", --attach', drive(24, 4, 'none', 0, 0, 'attach'), false); rc('restore'); return log('TOTAL ' + JSON.stringify(total))
  }
  if (short === 'kill') { judge('wsl.exe killed at 0 to 2.5 s', drive(220, 5, 'kill', 2500, 0)); return log('TOTAL ' + JSON.stringify(total)) }
  if (short) {
    judge('wsl.exe killed around the prompt', drive(120, 4, 'pid', req + 60, Math.max(0, req - 100)))
    judge('wsl.exe killed at 0 to 2.5 s', drive(120, 6, 'kill', 2500, 0))
    judge('stdout closed at 0 to 2.5 s', drive(60, 6, 'close', 2500, 0))
    rc('null'); judge('.bashrc with "exec >/dev/null", --attach', drive(12, 4, 'none', 0, 0, 'attach'), false); rc('restore'); return log('TOTAL ' + JSON.stringify(total))
  }
  judge('guest frozen at its pid line for 3.5 s', drive(120, 6, 'freeze', 3500))
  judge('wsl.exe silent from the start, killed after 4 s', drive(120, 6, 'silent', 4000))
  judge('wsl.exe silent after the pid line, killed after 4 s', drive(120, 6, 'silentpid', 4000))
  judge('stdout closed at 0 to 2.5 s', drive(300, 6, 'close', 2500, 0))
  judge('stdout closed around the prompt', drive(200, 4, 'closepid', req + 100, Math.max(0, req - 150)))
  judge('wsl.exe killed at 0 to 2.5 s', drive(500, 6, 'kill', 2500, 0))
  judge('wsl.exe killed around the prompt', drive(500, 4, 'pid', req + 60, Math.max(0, req - 100)))
  judge('wsl.exe killed close to the prompt', drive(400, 4, 'pid', req + 15, Math.max(0, req - 30)))
  judge('wsl.exe killed around the prompt, --attach', drive(300, 4, 'pid', 250, 0, 'attach'))
  for (const line of ['exec >/dev/null', 'exec >$HOME/x.out']) { rc(line.includes('null') ? 'null' : 'file'); for (const how of ['', 'attach']) judge(`.bashrc with "${line}", ${how ? '--attach' : 'own server'}`, drive(12, 4, 'none', 0, 0, how), false) }
  rc('restore')
  log('TOTAL ' + JSON.stringify(total))
}
