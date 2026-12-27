// SCRATCH, CI only: more.mjs <updates|uninstall> [terminals per update, comma separated]
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  LAB,
  HOME,
  UD,
  APP,
  DOMAIN,
  WORK,
  say,
  verdict,
  sh,
  until,
  exact,
  alive,
  install,
  policy,
  profile,
  open,
  appPid,
  quit,
  cli,
  page,
  daemons,
  only,
  stopEverything,
  ready,
  file,
  got,
  term,
  download,
  forget,
  failures
} from './mac-app.mjs'
const OLD = '1.4.323',
  NEW = '1.4.324',
  CYCLES = Number(process.env.CYCLES),
  COPIES = join(UD, 'daemon-host/macos')
const saved = (v) => join(LAB, 'kept', v)
/** Lets the app fetch and check its own helper once, then keeps the app and that copy for later rounds. */
async function save(v) {
  install(v)
  mkdirSync(saved(v), { recursive: true })
  sh(`/bin/cp -cR ${APP} "${saved(v)}/Orca.app"`)
  await profile()
  policy(1000, false, true)
  await open()
  cli(['repo', 'add', '--path', WORK, '--json'])
  await term('first')
  forget()
  const mark = await download()
  await quit()
  sh(`/bin/cp -cR "${join(mark, '..')}" "${saved(v)}/"`)
}
const place = (v) => {
  rmSync(APP, { recursive: true, force: true })
  sh(`/bin/cp -cR "${saved(v)}/Orca.app" ${APP}`)
}
/** As the app leaves it after fetching ahead of an update; the mark names the copied file itself. */
function put(v) {
  const name = readdirSync(saved(v)).find((n) => n.startsWith('terminal-host-')),
    copy = join(COPIES, name)
  mkdirSync(COPIES, { recursive: true, mode: 0o700 })
  chmodSync(join(UD, 'daemon-host'), 0o700)
  if (!existsSync(copy)) {
    sh(`/bin/cp -cR "${join(saved(v), name)}" "${copy}"`)
  }
  const s = statSync(join(copy, 'app.noindex/Orca Agents.app/Contents/MacOS/Orca Agents'))
  writeFileSync(join(copy, 'ready-for'), `${v}\n${s.ino}-${s.size}-${s.mtimeMs}`, { mode: 0o600 })
  return name
}
const listed = () => cli(['terminal', 'list', '--json']).result?.terminals ?? []
const send = (handle, text) =>
  cli(['terminal', 'send', '--terminal', handle, '--text', text, '--enter', '--json']).ok
const shows = (handle, text) =>
  JSON.stringify(
    cli(['terminal', 'read', '--terminal', handle, '--limit', '200', '--json']).result ?? {}
  ).includes(text)
const beats = (n) => got(`beat-${n}`).split('\n').map(Number)
async function openMany(count) {
  const list = []
  for (let i = 1; i <= count; i++) {
    const name = `t${i}`
    for (const f of [name, `${name}-again`, `beat-${name}`]) {
      rmSync(file(f), { force: true })
    }
    const r = await until(
      () => {
        const x = cli([
          'terminal',
          'create',
          '--worktree',
          `path:${WORK}`,
          '--title',
          name,
          '--json'
        ])
        return x.ok && x
      },
      60_000,
      3000
    )
    list.push({ name, handle: r?.result.terminal.handle })
  }
  await delay(3000)
  for (const t of list) {
    await until(
      async () => {
        send(
          t.handle,
          `echo $$ > ${file(t.name)}; echo MARK-${t.name}-$((40+2)); (while kill -0 $$ 2>/dev/null; do date +%s >> ${file(`beat-${t.name}`)}; sleep 1; done) &`
        )
        return until(() => got(t.name), 8000, 200)
      },
      60_000,
      1000
    )
    t.pid = Number(got(t.name)) || 0
    t.marked = await until(() => shows(t.handle, `MARK-${t.name}-42`), 15_000, 1000)
  }
  const ok = list.filter((t) => t.pid > 100 && t.marked).length
  verdict(ok === count, `${count} terminals open, run and show what is typed`, `${ok} of ${count}`)
  return list
}
async function viaUpdater() {
  const status = async () =>
    JSON.stringify((await page('window.api.updater.getStatus()')).value ?? {})
  await page('window.api.updater.check()')
  const offered = await until(
    async () => {
      const x = await status()
      return /1\.4\.\d+/.test(x) && !/checking/.test(x) && x
    },
    120_000,
    2000
  )
  const next = /1\.4\.(\d+)/.exec(offered || '')?.[0]
  await page('window.api.updater.download()')
  const s = await until(
    async () => {
      const x = await status()
      return /"downloaded"|error/.test(x) && x
    },
    600_000,
    3000
  )
  const staged = await until(
    () => ready().find((r) => readFileSync(r, 'utf8').startsWith(next)),
    90_000,
    1000
  )
  verdict(
    next === NEW && /"downloaded"/.test(s) && staged,
    `the app downloads ${next} and its helper`,
    s
  )
  const before = appPid()
  await page('window.api.updater.quitAndInstall()', 60_000)
  verdict(
    await until(
      () => sh(`/usr/bin/defaults read ${APP}/Contents/Info CFBundleShortVersionString`) === next,
      300_000,
      1000
    ),
    `the app replaces itself with ${next}`
  )
  await until(() => !alive(before), 60_000)
  await delay(5000)
  if (appPid()) {
    say(`it reopened as ${appPid()}`)
    await delay(10_000)
    process.kill(exact(appPid()), 'SIGTERM')
    await delay(6000)
  }
  return readdirSync(COPIES).find((n) => staged && staged.includes(n))
}
async function update(count, n) {
  await profile()
  place(OLD)
  policy(1000, false, true)
  put(OLD)
  await open()
  cli(['repo', 'add', '--path', WORK, '--json'])
  const list = await openMany(count)
  const old = await only('bun')
  verdict(old.runtime === 'bun' && old.launchd, 'before: one Bun daemon', JSON.stringify(old))
  let name
  if (n === 1) {
    name = await viaUpdater()
  } else {
    await quit()
    name = put(NEW)
    place(NEW)
  }
  const t0 = Date.now()
  await open()
  const wrong = []
  const d = await only()
  const args = d.pid ? sh(`/bin/ps -ww -o command= -p ${d.pid}`) : ''
  if (d.pid === old.pid || d.runtime !== 'bun' || !d.launchd || !name || !args.includes(name)) {
    wrong.push(`daemon ${JSON.stringify(d)}, wanted ${name}`)
  }
  let answered = 0,
    texts = 0
  for (const t of list) {
    if (!t.pid || !alive(t.pid)) {
      wrong.push(`${t.name}: shell ${t.pid} is gone`)
      continue
    }
    const f = file(`${t.name}-again`)
    const back = await until(
      async () => {
        const hit = listed().find(
          (x) => x.title === t.name || x.customTitle === t.name || x.handle === t.handle
        )
        if (!hit) {
          return false
        }
        t.now = hit.handle
        send(hit.handle, `echo $$ > ${f}`)
        return until(() => got(`${t.name}-again`), 5000, 200)
      },
      90_000,
      1000
    )
    if (Number(back) === t.pid) {
      answered++
    } else {
      wrong.push(`${t.name}: was ${t.pid}, answers ${back || 'nothing'}`)
      continue
    }
    if (await until(() => shows(t.now, `MARK-${t.name}-42`), 10_000, 1000)) {
      texts++
    } else {
      wrong.push(`${t.name}: its earlier text is gone`)
    }
  }
  const ms = Date.now() - t0
  await delay(2500)
  let gap = 0
  for (const t of list) {
    const b = beats(t.name)
    gap = Math.max(gap, ...b.slice(1).map((x, i) => x - b[i]))
    if (Date.now() / 1000 - b.at(-1) > 10) {
      wrong.push(`${t.name}: its loop stopped`)
    }
  }
  if (daemons().length !== 1) {
    wrong.push(`daemons ${JSON.stringify(daemons())}`)
  }
  verdict(
    !wrong.length,
    `UPDATE ${count} terminals, ${n}${n === 1 ? ' (own updater)' : ''}: ${answered} answer, ${texts} keep their text, longest pause of a loop ${gap} s, all checked after ${ms} ms`,
    wrong.join('; ')
  )
  if (wrong.length) {
    const to = join(LAB, `wrong-${count}-${n}`)
    sh(`mkdir -p "${to}"; cp -R "${UD}/logs" "${LAB}/app-log.txt" "${LAB}/shell" "${to}/"`)
    writeFileSync(
      join(to, 'state.txt'),
      `${JSON.stringify({ list, listed: listed() }, null, 2)}\n${sh('ps axww -o pid,ppid,lstart,args | grep -i orca; launchctl list | grep -i orca')}`
    )
  }
  await quit()
}
async function updates() {
  await save(OLD)
  await save(NEW)
  for (const count of process.argv[3].split(',').map(Number)) {
    for (let n = 1; n <= CYCLES; n++) {
      try {
        await update(count, n)
      } catch (e) {
        verdict(false, `UPDATE ${count} terminals, ${n} ended early`, e.stack)
      }
    }
  }
}
const markers = () => sh(`ls "${UD}/runtime/bun-aot-failures" 2>/dev/null`) || 'none'
async function serve(runtime) {
  await profile()
  place(NEW)
  policy(1000, runtime === 'node', true)
  if (runtime === 'bun') {
    put(NEW)
  }
  await open()
  cli(['repo', 'add', '--path', WORK, '--json'])
  const list = await openMany(2)
  const d = await only(runtime)
  verdict(d.runtime === runtime, `terminals run on ${runtime}`, JSON.stringify(d))
  return { list, d }
}
/** Folders and files with Orca's name or marks outside the project, hashes left out so both runtimes compare. */
const leftovers = () =>
  sh(
    `cd ${HOME}; find "${UD}/daemon-host" "${UD}/runtime" -maxdepth 3 2>/dev/null; ls -d .orca/* Library/LaunchAgents/*orca* 2>/dev/null; grep -rIl -i orca .claude .codex .config .gemini .cursor .zshrc .zprofile .bashrc .profile 2>/dev/null | head -40`
  )
    .replaceAll(UD, 'UD')
    .replaceAll(/[0-9a-f]{12,}/g, '#')
    .split('\n')
    .filter(Boolean)
    .sort()
const jobs = () => sh(`/bin/launchctl list | awk '{print $3}' | grep com.stablyai.orca`)
async function uninstall() {
  await save(NEW)
  const left = {}
  for (const runtime of ['node', 'bun']) {
    const { list } = await serve(runtime)
    const plan = (await page('window.api.orcaUninstall.getPlan()')).value
    say(`${runtime} plan: ${JSON.stringify(plan).slice(0, 900)}`)
    const t = Date.now()
    const commit = (id) =>
      page(`window.api.orcaUninstall.commitPlan(${JSON.stringify(id)}, () => {})`)
    let r = await commit(plan?.planId)
    if (r.value?.status === 'reconfirm') {
      say(`${runtime}: it asks to confirm again`)
      r = await commit(r.value.plan.planId)
    }
    say(`${runtime} result: ${JSON.stringify(r).slice(0, 900)}`)
    verdict(r.value?.status === 'committed', `${runtime}: the uninstall runs`)
    const gone = await until(
      () => !daemons().length && !list.some((x) => alive(x.pid)) && !jobs(),
      60_000
    )
    verdict(
      gone,
      `${runtime}: no daemon, shell or launchd job is left`,
      `${Date.now() - t} ms; ${JSON.stringify(daemons())} shells ${list.filter((x) => alive(x.pid)).length} jobs ${jobs() || 'none'}`
    )
    const app = appPid()
    const quitting = `window.api.orcaUninstall.finish('quit', ${JSON.stringify(r.value?.plan.planId)})`
    say(`${runtime} finish: ${JSON.stringify(await page(quitting, 30_000)).slice(0, 300)}`)
    verdict(await until(() => !alive(app), 60_000), `${runtime}: the app quits`)
    await delay(20_000)
    verdict(
      !daemons().length && !jobs(),
      `${runtime}: nothing comes back in 20 s`,
      JSON.stringify(daemons())
    )
    left[runtime] = leftovers()
    say(
      `${runtime} leaves ${sh(`du -sh "${UD}/daemon-host" | cut -f1`)} of helpers: ${left[runtime].join(' ')}`
    )
    await stopEverything()
  }
  const extra = left.bun.filter((x) => !left.node.includes(x))
  verdict(
    extra.every((x) => x.startsWith('UD/daemon-host/macos/')),
    'Bun leaves nothing else than Node',
    extra.join(' ') || 'nothing extra'
  )
  // What a logout does to one job; a real logout would end this CI job.
  for (const runtime of ['node', 'bun']) {
    const { list, d } = await serve(runtime)
    await quit()
    const t = Date.now()
    sh(`/bin/launchctl bootout ${DOMAIN}/${d.launchd}`)
    const gone = await until(() => !alive(d.pid), 60_000, 50)
    say(
      `${runtime} bootout: daemon ${gone ? `gone after ${Date.now() - t} ms` : 'STILL THERE'}; shells alive ${list.filter((x) => alive(x.pid)).length} of 2`
    )
    await delay(5000)
    await open()
    forget()
    await term('back')
    const again = await only()
    verdict(
      gone && again.pid && again.runtime === runtime,
      `${runtime}: after a bootout, reopening serves terminals on ${runtime} again`,
      `${JSON.stringify(again)}; breaker ${markers()}; old shells alive ${list.filter((x) => alive(x.pid)).length}`
    )
    await quit()
    await stopEverything()
  }
}
const part = process.argv[2]
say(
  `#### more ${process.argv.slice(2).join(' ')} on macOS ${sh('sw_vers -productVersion')} ${process.arch}`
)
try {
  await { updates, uninstall }[part]()
} catch (e) {
  verdict(false, `${part} ended early`, e.stack)
}
await stopEverything()
sh(`cp -R "${UD}/logs" "${LAB}/logs-${part}" 2>/dev/null; rm -rf "${LAB}/kept"`)
say(`more ${part}: ${failures() ? `${failures()} FAILED` : 'all passed'}`)
process.exit(failures() ? 1 : 0)
