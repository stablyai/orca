// LAB ONLY. node run.mjs <case...>; SETUP_NEW / SETUP_OLD are the published installers.
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
const { say, check, need, sleep, j, Orca, newProfile, LAB } = L
const NEW = process.env.SETUP_NEW,
  OLD = process.env.SETUP_OLD,
  SHELLS = ['powershell.exe', 'cmd.exe', 'git-bash']
const ARMS = ['node', 'bun']
const FLOOD = join(LAB, 'flood.txt')
fs.writeFileSync(
  FLOOD,
  Array.from(
    { length: 105000 },
    (_, i) => `${i} \x1b[3${i % 8}m${'abcdefghij'.repeat(8)}\x1b[0m`
  ).join('\r\n')
)
const flood = {
  'powershell.exe': `cmd /c type ${FLOOD}`,
  'cmd.exe': `type ${FLOOD}`,
  'git-bash': `cat ${FLOOD.replaceAll('\\', '/')}`
}
const daemonLines = (o) =>
  o.log
    .split('\n')
    .filter((l) => /\[daemon\]|bun|handover/i.test(l))
    .slice(-8)
    .map((l) => l.trim().slice(0, 260))
const marker = (o) => {
  const d = join(o.ud, 'runtime', 'bun-aot-failures')
  return fs.existsSync(d)
    ? fs.readdirSync(d).map((f) => [f, fs.readFileSync(join(d, f), 'utf8').trim()])
    : []
}
const ensureNew = () => {
  if (L.appVersion() !== '1.4.324') {
    const r = L.install(NEW)
    say('installed', j(r))
    need(r.exit === 0 && r.version === '1.4.324', j(r))
  }
}
const expectKind = (o, kind) => {
  const d = o.daemon()
  need(d.kind === kind, `daemon is ${j(d)}, expected ${kind}; ${j(daemonLines(o))}`)
  return d
}
const both = async (f, settings) => {
  for (const arm of ARMS) {
    const o = new Orca(newProfile(arm, settings))
    try {
      await f(arm, o)
    } catch (e) {
      await check(`${arm} case ran to its end`, () => {
        throw e
      })
      say('app log', j(daemonLines(o), 3000))
    } finally {
      o.destroy()
      await sleep(1500)
    }
  }
}
const size = {
  'powershell.exe': [
    '"S$($Host.UI.RawUI.WindowSize.Width)x$($Host.UI.RawUI.WindowSize.Height)"',
    /S101x33/
  ],
  'cmd.exe': ['mode con', /Columns:\s+101/],
  'git-bash': ['stty size', /33 101/]
}
export {
  NEW,
  OLD,
  SHELLS,
  ARMS,
  FLOOD,
  flood,
  daemonLines,
  marker,
  ensureNew,
  expectKind,
  both,
  size
}
