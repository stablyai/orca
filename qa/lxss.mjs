// What the registry says about a WSL 1 and a WSL 2 distro, next to wsl.exe's own answer
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
const OUT = process.env.QA_OUT, T = join(process.env.RUNNER_TEMP, 'lxss'); for (const d of [OUT, T]) mkdirSync(d, { recursive: true })
const log = (m) => { const l = `${new Date().toISOString().slice(11, 23)} ${m}`; console.log(l); appendFileSync(join(OUT, 'lxss.txt'), l + '\n') }
const sh = (f, ...a) => { const r = spawnSync(f, a, { encoding: 'utf8', timeout: 400000, windowsHide: true, env: { ...process.env, WSL_UTF8: '1' } }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() + ` [exit ${r.status}]` }
const show = (t) => { log(`== ${t}\n${sh('wsl.exe', '-l', '-v')}`); log(sh('reg.exe', 'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', '/s').split(/\r?\n/).filter((l) => /HKEY|DistributionName|Version|Flags|State/.test(l)).join('\n')) }
log(sh('wsl.exe', '--version')); show('before'); const tar = join(T, 'one.tar'); sh('wsl.exe', '--terminate', 'qarun'); log('export ' + sh('wsl.exe', '--export', 'qarun', tar))
log('import as WSL 1 ' + sh('wsl.exe', '--import', 'qaone', join(T, 'qaone'), tar, '--version', '1')); log('kernel ' + sh('wsl.exe', '-d', 'qaone', '--', 'uname', '-r')); show('imported as WSL 1')
log('convert to 2 ' + sh('wsl.exe', '--set-version', 'qaone', '2')); show('converted to WSL 2'); log('convert to 1 ' + sh('wsl.exe', '--set-version', 'qaone', '1')); show('converted back to WSL 1')
