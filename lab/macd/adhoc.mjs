// SCRATCH, CI only: adhoc.mjs <files|app>. OLD is published 1.4.324, NEW the signed adhoc build.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import * as m from './mac-app.mjs'
const { LAB, UD, WORK, say, verdict, sh, until, alive, exact, terms } = m
const OLD = '1.4.324',
  NEW = process.env.NEW,
  { arch } = process
const run = (p, a) => {
  const r = spawnSync(p, a, { encoding: 'utf8' })
  return { ok: r.status === 0, text: `${r.stdout}${r.stderr}`.trim() }
}
const app = (v) => {
  const d = join(LAB, 'apps', v)
  if (!existsSync(d)) {
    mkdirSync(d, { recursive: true })
    run('/usr/bin/ditto', [
      '-x',
      '-k',
      join(LAB, 'dl', v, `Orca-${v}${arch === 'arm64' ? '-arm64' : ''}-mac.zip`),
      d
    ])
  }
  return join(d, 'Orca.app')
}
function files() {
  const look = (v, part) => {
    const p = part ? join(app(v), part) : app(v)
    const d = run('/usr/bin/codesign', ['-dvvv', '-r-', p]).text
    const one = (n) => new RegExp(`^${n}=(.*)$`, 'm').exec(d)?.[1]
    return {
      id: one('Identifier'),
      team: one('TeamIdentifier'),
      authority: one('Authority'),
      flags: /flags=(\S+)/.exec(d)?.[1],
      requirement: d.split('designated => ')[1]?.split('\n')[0].trim(),
      entitlements: sh(
        `/usr/bin/codesign -d --entitlements - --xml "${p}" 2>/dev/null | /usr/bin/plutil -convert json -o - - `
      )
    }
  }
  const HELPER = 'Contents/Helpers/Orca Agents.app'
  for (const [name, part] of [
    ['app', ''],
    ['terminal helper', HELPER]
  ]) {
    const p = part ? join(app(NEW), part) : app(NEW)
    for (const [what, r] of [
      [
        'codesign --verify --deep --strict',
        run('/usr/bin/codesign', ['--verify', '--deep', '--strict', p])
      ],
      [
        'notarized',
        run('/usr/bin/codesign', ['--verify', '--strict', '--check-notarization', '-R=notarized', p])
      ],
      ['Gatekeeper', run('/usr/sbin/spctl', ['-a', '-vv', '-t', 'exec', p])]
    ]) {
      verdict(r.ok, `${name}: ${what}`, r.text)
    }
    const [a, b] = [look(OLD, part), look(NEW, part)]
    for (const k of Object.keys(a)) {
      verdict(
        Boolean(a[k]) && a[k] === b[k],
        `${name}: ${k} as in ${OLD}`,
        a[k] === b[k] ? a[k] : `${a[k]} -> ${b[k]}`
      )
    }
    const plist = (v) =>
      JSON.parse(
        sh(
          `/usr/bin/plutil -convert json -o - "${part ? join(app(v), part) : app(v)}/Contents/Info.plist"`
        )
      )
    const [x, y] = [plist(OLD), plist(NEW)]
    const differs = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(
      (k) => JSON.stringify(x[k]) !== JSON.stringify(y[k])
    )
    say(
      `${name}: Info.plist differs in`,
      JSON.stringify(differs.map((k) => [k, x[k], y[k]])).slice(0, 900)
    )
    verdict(
      differs.every((k) => /Version/.test(k) && k !== 'LSMinimumSystemVersion'),
      `${name}: Info.plist differs only in version keys`,
      differs.join(' ')
    )
  }
  const staple = run('/usr/bin/xcrun', ['stapler', 'validate', app(NEW)])
  verdict(staple.ok, 'app: stapled', staple.text)
  const machos = (v) =>
    sh(
      `cd "${app(v)}" && find . -type f -perm -100 -print0 | xargs -0 file | grep -E 'Mach-O' | cut -d: -f1 | sed 's/ (for arch.*//' | sort -u`
    ).split('\n')
  const signed = (v) =>
    Object.fromEntries(
      machos(v).map((f) => [
        f,
        run('/usr/bin/codesign', ['-dvv', join(app(v), f)])
          .text.split('\n')
          .filter((l) => /^(Identifier|TeamIdentifier)=/.test(l))
          .join(' ')
      ])
    )
  const [a, b] = [signed(OLD), signed(NEW)]
  const other = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => a[f] !== b[f])
  say(`programs inside: ${Object.keys(a).length} and ${Object.keys(b).length}; different:`)
  other.forEach((f) => say(`  ${f}: ${a[f] ?? 'absent'} -> ${b[f] ?? 'absent'}`))
}
async function appSteps() {
  m.install(OLD)
  await m.profile()
  await m.open()
  m.cli(['repo', 'add', '--path', WORK, '--json'])
  await m.term('a')
  await m.term('b')
  await m.identity(await m.only('node'), `${OLD} node`)
  await m.type('b', `for i in $(seq 1 100000); do echo $i > ${m.file('tick')}; sleep 1; done`)
  await delay(3000)
  const { b } = terms
  delete terms.b
  await m.quit()
  m.install(NEW)
  await m.open()
  await m.same('after the update')
  const d = await m.only()
  say('daemon after the update:', JSON.stringify(d))
  await m.identity(d, 'after the update')
  const n = Number(m.got('tick'))
  await delay(4000)
  verdict(
    alive(b.pid) && Number(m.got('tick')) > n,
    'a running loop goes on through the update',
    `${n} then ${m.got('tick')}`
  )
  await m.heavy('a', 'updated')
  await m.term('c')
  await m.quit()
  await m.open()
  await m.same('second start')
  const old = await m.only('node')
  process.kill(exact(old.pid), 'SIGKILL')
  const t = Date.now()
  const next = await until(() => m.daemons().find((x) => x.pid !== old.pid), 60_000, 200)
  verdict(next, 'kill -9: a new daemon within 60 s', `${Date.now() - t} ms ${JSON.stringify(next)}`)
  await delay(5000)
  say('shells alive after the kill:', Object.values(terms).filter((x) => alive(x.pid)).length)
  m.forget()
  await m.term('after-kill')
  await m.heavy('after-kill', 'after-kill')
  await m.quit()
  // The switch is on, but no signed file exists for this build.
  let asked = 0
  const srv = createServer((_q, r) => {
    asked++
    r.statusCode = 404
    r.end()
  })
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok))
  m.policy(1000, false)
  await m.open({
    ORCA_DAEMON_JIT_RUNTIME_URL: `http://127.0.0.1:${srv.address().port}/${m.asset}`
  })
  await until(() => asked > 0, 150_000, 1000)
  await delay(20_000)
  const left = sh(`ls "${UD}/daemon-host/macos" | grep -i staging`)
  verdict(
    asked > 0 && !m.ready().length && !left,
    'switch on without a file: nothing installed, nothing left',
    `${asked} requests ${left}`
  )
  m.forget()
  await m.restart()
  await m.term('still-node')
  verdict((await m.only('node')).runtime === 'node', 'switch on without a file: Node goes on')
  srv.close()
}
say(`#### ${process.argv[2]} ${NEW} on macOS ${sh('sw_vers -productVersion')} ${arch}`)
try {
  await { files, app: appSteps }[process.argv[2]]()
} catch (e) {
  verdict(false, `${process.argv[2]} ended early`, e.stack)
}
await m.stopEverything()
sh(`cp -R "${UD}/logs" "${LAB}/logs-adhoc" 2>/dev/null`)
say(m.failures() ? `${m.failures()} FAILED` : 'all passed')
process.exit(m.failures() ? 1 : 0)
