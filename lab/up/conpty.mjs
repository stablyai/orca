// LAB ONLY. What the packaged app's service keeps of real commands and agents on Windows, saved as it is for the trimming check (own PR ahead of 94242).
import * as fs from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import * as L from './lib.mjs'
import { text, node, cmd, clear, make, send } from './steps.mjs'
import { serviceState } from './service-state.mjs'
const { say, sleep, until, need } = L,
  { OUT, LAB } = process.env,
  bin = join(LAB, 'agents', 'node_modules', '.bin')
const model = spawn(node, [join(L.HERE, 'fake-model.mjs'), '150'], { stdio: 'ignore' })
const o = new L.Orca(L.newProfile('conpty')),
  T = []
const print = (k) => [1, node, join(L.HERE, 'print.cjs'), k]
const RUN = {
  plain: print('plain'),
  color: print('color'),
  link: print('link'),
  progress: print('progress'),
  wide: print('wide'),
  gitlog: [
    40,
    'git',
    '-C',
    join(LAB, 'repo'),
    '--no-pager',
    'log',
    '--graph',
    '--color=always',
    '-n',
    '1500'
  ],
  dir: [2, 'cmd.exe', '/c', 'dir /s C:\\Windows\\System32'],
  powershell: [
    3,
    'powershell.exe',
    '-NoProfile',
    '-Command',
    'Get-ChildItem -Recurse C:\\Windows\\System32 -ErrorAction SilentlyContinue'
  ],
  findstr: [3, 'findstr.exe', '/s', '/n', 'e', 'C:\\Windows\\System32\\*.xml'],
  claude: [1, join(bin, 'claude.cmd'), '--dangerously-skip-permissions', 'go'],
  'claude-inline': [1, join(bin, 'claude.cmd'), '--dangerously-skip-permissions', 'go'],
  codex: [1, join(bin, 'codex.cmd'), 'go'],
  'codex-inline': [1, join(bin, 'codex.cmd'), '--no-alt-screen', 'go']
}
try {
  L.install('1.4.327-lab.main')
  await o.open()
  await sleep(3000)
  await clear(o)
  const home = join(LAB, 'agent-home').replaceAll('\\', '/')
  for (const [name, [times, ...run]] of Object.entries(RUN)) {
    const t = await make(o, name)
    T.push(t)
    if (/claude|codex/.test(name)) {
      const env = {
        USERPROFILE: home,
        HOME: home,
        CODEX_HOME: `${home}/.codex`,
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8099',
        ANTHROPIC_API_KEY: 'sk-ant-fake-lab-key-0123456',
        LAB_KEY: 'x',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_AUTOUPDATER: '1',
        ...(name === 'claude-inline' ? { CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1' } : {})
      }
      await send(
        o,
        t,
        Object.entries(env)
          .map(([k, v]) => `$env:${k}='${v}'`)
          .join('; ')
      )
      await send(o, t, `cd '${join(LAB, 'agent-project')}'`)
    }
    await send(o, t, cmd(node, join(L.HERE, 'loop.cjs'), o.x, name, String(times), ...run))
    await until(`${name} waits`, () => text(join(o.x, `${name}.ready`)), 30000)
  }
  const d = o.daemons()
  need(d.length === 1, 'one service')
  need(!(await o.quit()).forced, 'the app did not quit')
  fs.writeFileSync(join(o.x, 'go'), '')
  await sleep(+process.env.RUN_MS)
  const held = await serviceState(d[0].pid, true)
  for (const h of held) {
    const t = T.find((x) => x.pid === h.shell),
      name = t?.name ?? h.session.slice(-8)
    fs.writeFileSync(join(OUT, `${name}.json`), JSON.stringify(h))
    say(
      'HELD',
      name,
      'overflowed',
      h.overflowed,
      'chars',
      h.older?.chars,
      h.newest?.chars,
      'base',
      h.older?.base,
      h.newest?.base,
      'ended',
      text(join(o.x, `${name}.done`)) || 'no'
    )
  }
} catch (e) {
  say('STOPPED', String(e.stack ?? e).slice(0, 900))
  await o.shot('conpty')
  process.exitCode = 1
} finally {
  o.destroy()
  for (const t of T) {
    L.kill(+text(join(o.x, `${t.name}.ready`)))
    L.kill(t.pid)
  }
  model.kill()
}
process.exit()
