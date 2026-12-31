// SCRATCH, CI only: hourly.mjs <panes|cleanup|moved>. RULE.txt PANES 3, CLEANUP and MOVED; NEW is a signed hourly with its own Bun file.
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import * as m from './mac-app.mjs'

const { LAB, UD, WORK, asset, say, verdict, sh, until, exact, alive, terms, file, got } = m
const NEW = process.env.NEW
/** Same service protocol as the hourly, so its service counts as the current one. */
const BEFORE = '1.4.329'
const packed = readFileSync(join(LAB, 'dl', NEW, asset))
const sum = readFileSync(join(LAB, 'dl', NEW, `${asset}.sha256`))
const srv = createServer((q, r) => {
  const body = q.url.endsWith('.sha256') ? sum : packed
  r.setHeader('content-length', body.length)
  r.end(body)
})
await new Promise((ok) => {
  srv.listen(0, '127.0.0.1', ok)
})
const installNew = () => {
  m.install(NEW)
  m.serveHelper(`http://127.0.0.1:${srv.address().port}/${asset}`)
}
/** Published, so its Bun file comes from its real address. */
const installBefore = (version = BEFORE) => {
  m.serveHelper('')
  m.install(version)
}
const markers = () => sh(`ls "${UD}/runtime/bun-aot-failures" 2>/dev/null`)
const shells = () => Object.values(terms).map((x) => x.pid)
const allShellsLive = () => shells().every(alive)

async function on(runtime, why) {
  const d = await m.only(runtime)
  verdict(d.runtime === runtime, `${why}: the daemon runs on ${runtime}`, JSON.stringify(d))
  return d
}

/** A new profile whose terminals run on `runtime`; both have the helper on disk. */
async function serveOn(runtime, names) {
  m.forget()
  await m.profile()
  m.policy(1000, false)
  await m.open()
  m.cli(['repo', 'add', '--path', WORK, '--json'])
  await m.term('first')
  await on('node', 'before the download')
  await m.download()
  if (runtime === 'node') {
    await m.quit()
    m.policy(1001, true)
    await m.open()
  }
  m.forget()
  await m.restart()
  for (const n of names) {
    await m.term(n)
  }
  return on(runtime, 'start')
}

const seconds = (from) => Math.round((Date.now() - from) / 100) / 10

function driver(p, why, tag, frozenAt) {
  let n = 0
  const click = (name, scope = p) =>
    scope
      .getByRole('button', { name })
      .first()
      .click({ timeout: 4000 })
      .then(
        () => true,
        () => false
      )
  const text = () => p.evaluate(() => document.body.innerText)
  return {
    click,
    text,
    issue: () => p.getByText('Terminal issue').count(),
    idle: () => until(async () => !(await p.getByText('Restarting…').count()), 90_000, 100),
    async shot(what) {
      const said = await text().catch((e) => e.message)
      say(
        `PANES ${why}, ${seconds(frozenAt)} s, ${what}: ${said.replace(/\s+/g, ' ').slice(0, 1500)}`
      )
      await p
        .screenshot({ path: join(LAB, `panes-${tag}-${n++}.png`), timeout: 15_000 })
        .catch(() => say('no picture'))
    },
    async typed(what, was) {
      const name = `pane-${n}`
      rmSync(file(name), { force: true })
      const from = Date.now()
      const ok = await until(
        async () => {
          await p
            .locator('.xterm-helper-textarea:visible')
            .last()
            .focus({ timeout: 1000 })
            .catch(() => {})
          await p.keyboard.type(`echo $$ > ${file(name)}`)
          await p.keyboard.press('Enter')
          await delay(700)
          return existsSync(file(name))
        },
        20_000,
        300
      )
      say(
        `PANES ${why}, ${what}: pane takes typing ${Boolean(ok)}, shell ${got(name)}, was ${was}, after ${seconds(from)} s`
      )
      return ok ? Number(got(name)) : 0
    }
  }
}

async function closeMessage(p, ui, why) {
  await p
    .locator('div', { has: p.getByText('Terminal issue') })
    .getByRole('button', { name: /^dismiss$/i })
    .last()
    .click({ timeout: 4000 })
    .catch(() => say('PANES no close button'))
  await until(async () => !(await ui.issue()), 5000, 200)
  verdict(!(await ui.issue()), `${why}: the pane's message is closed`)
}

async function judgeRecovers({ ui, why, d, w2, second, updated }) {
  say(`PANES ${why}: services ${JSON.stringify(m.daemons())}, was ${d.pid}`)
  verdict(
    second && allShellsLive() && (alive(d.pid) || (updated && m.daemons().length === 1)),
    `${why}: a second question came and nothing had ended`,
    `question ${second}, shells ${allShellsLive()}, service ${alive(d.pid)}`
  )
  await until(async () => !(await ui.issue()), 15_000, 250)
  const needed = Boolean(await ui.issue())
  if (needed) {
    await ui.click(/^retry$/i)
  }
  verdict(
    (await ui.typed('Retry', w2)) === w2,
    `${why}: after Cancel the pane has its same shell again`
  )
  verdict(!needed, `${why}: and that without Retry`)
}

async function judgeSilent({ ui, why, d, w2, second, kind, pressed, settled }) {
  verdict(
    !second && !alive(d.pid),
    `${why}: one question, the silent service is gone`,
    `second ${second}, ${settled} s`
  )
  if (kind !== 'node') {
    const [counted, not] = kind === 'bun' ? [BEFORE, NEW] : [NEW, BEFORE]
    verdict(
      markers().includes(counted) && !markers().includes(not),
      `${why}: the hang marks ${counted} only`,
      markers() || 'none'
    )
  }
  const shell = await ui.typed('no Retry', w2)
  const total = seconds(pressed)
  verdict(
    shell && shell !== w2 && !(await ui.issue()),
    `${why}: the pane works again by itself and its message is gone`,
    `${total} s after Restart service`
  )
  verdict(
    total <= 25,
    `${why}: from Restart service to a working pane in at most 25 s`,
    `${total} s`
  )
}

async function pane(kind, how) {
  const why = `${NEW} on ${kind}, ${how}`
  const updated = kind === 'bun'
  if (updated) {
    installBefore()
  } else {
    installNew()
  }
  const d = await serveOn(kind === 'node' ? 'node' : 'bun', ['w1', 'w2'])
  m.cli(['terminal', 'switch', '--terminal', terms.w2.handle, '--json'])
  await delay(5000)
  const w2 = terms.w2.pid
  await m.quit()
  if (updated) {
    installNew()
  }
  process.kill(exact(d.pid), 'SIGSTOP')
  const frozenAt = Date.now()
  await m.open()
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const p = browser
    .contexts()[0]
    .pages()
    .find((x) => !/devtools/.test(x.url()))
  const ui = driver(p, why, `${kind}-${how}`, frozenAt)
  await ui.click(/not now/i)
  await ui.click(/got it/i)
  await p
    .getByText('master', { exact: true })
    .first()
    .click({ timeout: 4000 })
    .catch(() => say('PANES no workspace row'))
  verdict(
    await until(ui.issue, 120_000, 250),
    `${why}: the pane shows its message`,
    `${seconds(frozenAt)} s`
  )
  await delay(700)
  await ui.shot('message')
  const said = await ui.text()
  const box = await until(
    () => p.getByRole('button', { name: /^restart service$/i }).count(),
    40_000,
    250
  )
  await ui.shot('Restart service')
  verdict(
    /isn.t responding/.test(said) &&
      /may still be running/.test(said) &&
      !/Quit and reopen/i.test(said),
    `${why}: the message names the silent service and not "Quit and reopen"`
  )
  if (how === 'dismissed') {
    await closeMessage(p, ui, why)
  }
  verdict(box && (await ui.click(/^restart service$/i)), `${why}: Restart service is offered`)
  const pressed = Date.now()
  const dialog = p.locator('[role=dialog],[role=alertdialog]').last()
  await dialog.waitFor({ timeout: 10_000 }).catch(() => {})
  await ui.shot('question 1')
  if (how === 'recovers') {
    process.kill(exact(d.pid), 'SIGCONT')
    await delay(3000)
  }
  const answered = Date.now()
  await ui.click(/^restart$/i, dialog)
  await delay(500)
  await ui.idle()
  const again = p
    .locator('[role=dialog]:visible,[role=alertdialog]:visible')
    .last()
    .filter({ hasText: /restart/i })
  const second = await ui.click(/^cancel$/i, again)
  const settled = seconds(answered)
  await ui.shot(second ? 'second question, cancelled' : 'settled')
  const seen = { ui, why, d, w2, second, updated, kind, pressed, settled }
  await (how === 'recovers' ? judgeRecovers(seen) : judgeSilent(seen))
  await ui.shot('end')
  await browser.close()
  m.forget()
  if (alive(d.pid)) {
    process.kill(exact(d.pid), 'SIGKILL')
  }
  await m.quit()
  await m.stopEverything()
}

async function panes() {
  for (const how of ['silent', 'recovers', 'dismissed']) {
    await pane('node', how)
  }
  for (const kind of ['bun', 'own']) {
    for (const how of ['silent', 'recovers']) {
      await pane(kind, how)
    }
  }
}

const copies = () =>
  m.ready().map((r) => ({ dir: join(r, '..'), version: readFileSync(r, 'utf8').split('\n')[0] }))
const versions = () => copies().map((c) => c.version)
const look = (when) =>
  say(
    `CLEANUP ${when}: ready ${versions().join()}, folders ${sh(`ls "${UD}/daemon-host/macos"`).split('\n').join(' ')}, services ${JSON.stringify(m.daemons())}`
  )

async function cleanupFrom(before) {
  installBefore(before)
  const d = await serveOn('bun', ['c1', 'c2'])
  const old = copies().find((c) => c.version === before)
  const command = sh(`/bin/ps -ww -o command= -p ${exact(d.pid)}`)
  verdict(
    old && command.includes(old.dir),
    `the ${before} service runs from the file under test`,
    old?.dir
  )
  look('before the update')
  await m.quit()
  installNew()
  const updatedAt = Date.now()
  await m.open()
  verdict(
    await until(() => versions().includes(NEW), 240_000, 1000),
    `${NEW} fetches its own Bun file`,
    `${seconds(updatedAt)} s`
  )
  // The cleanup starts at most 60 s after the app.
  await delay(Math.max(0, 90_000 - (Date.now() - updatedAt)))
  look('updated')
  verdict(
    existsSync(old.dir) || !alive(d.pid),
    `from ${before}: the old file stays while its service lives`,
    `service ${alive(d.pid)}, file ${existsSync(old.dir)}`
  )
  await m.same('after the update')
  m.forget()
  await m.restart()
  await m.term('new')
  verdict(
    await until(() => !alive(d.pid), 30_000),
    `from ${before}: the old service is gone after Restart`
  )
  const next = await on('bun', 'after Restart')
  const mine = copies().find((c) => c.version === NEW)
  verdict(
    mine && next.pid && sh(`/bin/ps -ww -o command= -p ${next.pid}`).includes(mine.dir),
    "the new service runs from the hourly's own file"
  )
  look('after Restart')
  await m.quit()
  const reopenedAt = Date.now()
  await m.open()
  verdict(
    await until(() => !existsSync(old.dir), 120_000, 1000),
    `from ${before}: the old file is gone after the next start`,
    `${seconds(reopenedAt)} s`
  )
  look('at the end')
  verdict(versions().join() === NEW, "only this version's Bun file is left", versions().join())
  await m.same('after the cleanup')
  await on('bun', 'after the cleanup')
  verdict(!markers(), `from ${before}: no failure marked`, markers() || 'none')
  await m.quit()
  await m.stopEverything()
}

async function cleanup() {
  await cleanupFrom(BEFORE)
  await cleanupFrom('1.4.327')
}

const PROTOCOL = 77
const daemonFile = (name) => join(UD, 'daemon', name)

function link(path, token, role) {
  return new Promise((ok, no) => {
    const s = connect({ path })
    let text = ''
    s.on('error', no)
    s.on('data', (b) => {
      text += b
      const lines = text.split('\n')
      text = lines.pop()
      for (const line of lines.map((l) => JSON.parse(l))) {
        if (line.type === 'hello') {
          ok(s)
        } else {
          s.emit('answer', line)
        }
      }
    })
    s.write(
      `${JSON.stringify({ type: 'hello', version: PROTOCOL, token, clientId: 'lab-chat', role })}\n`
    )
  })
}

const ask = (s, id, type, payload) =>
  new Promise((ok) => {
    s.on('answer', (x) => {
      if (x.id === id) {
        ok(x)
      }
    })
    setTimeout(() => ok({ error: 'no answer' }), 30_000)
    s.write(`${JSON.stringify({ id, type, payload })}\n`)
  })

/** A chat's agent in this service, started as the app does it, so it works on after the app quits. */
async function chat(service) {
  const command = sh(`/bin/ps -ww -o args= -p ${exact(service)}`)
  const path = /--socket (.+?\.sock)/.exec(command)[1]
  const token = readFileSync(daemonFile(`daemon-v${PROTOCOL}.token`), 'utf8').trim()
  const owner = sh(`find "${m.APP}" -name orca-provider-exec -type f | head -1`)
  const control = await link(path, token, 'control')
  const stream = await link(path, token, 'stream')
  const spec = {
    command: '/bin/cat',
    args: [],
    cwd: m.HOME,
    env: { PATH: '/usr/bin:/bin' },
    ownerExecutable: owner
  }
  const made = await ask(control, 'lab-1', 'relaySpawn', { spec, chatKey: 'lab', agent: 'lab' })
  const { relayId, pid } = made.payload ?? made.result ?? {}
  say('chat started:', JSON.stringify(made).slice(0, 300))
  // Read once: a chat nobody ever read ends after a minute.
  const read = await ask(control, 'lab-2', 'relayAttach', { relayId, fromSeq: 0 })
  say('chat read:', JSON.stringify(read).slice(0, 300))
  control.destroy()
  stream.destroy()
  return pid
}

const press = (at) =>
  at
    .first()
    .click({ timeout: 5000 })
    .then(
      () => true,
      () => false
    )

/** Presses the real button in Settings, as a user does. */
async function pressRestartDaemon(p) {
  const button = (name, scope = p) => scope.getByRole('button', { name })
  const restart = button(/^restart daemon$/i, p.locator('#terminal-manage-sessions'))
  if (await restart.count()) {
    return press(restart)
  }
  await press(button(/not now/i))
  await press(button(/got it/i))
  // A second card lies over the Settings button for 10 s.
  await press(
    p
      .locator('[aria-labelledby=unified-sidebar-outro-heading]')
      .getByRole('button', { name: 'Close', exact: true })
  )
  await p.getByRole('button', { name: 'Settings', exact: true }).first().click({ timeout: 20_000 })
  await delay(2000)
  await press(button(/^terminal$/i, p.locator('[data-settings-sidebar]')))
  await delay(2000)
  if (!(await restart.count())) {
    await p.getByPlaceholder('Search settings').first().fill('Manage Sessions', { timeout: 5000 })
    await delay(1500)
    await press(p.getByText(/manage sessions/i))
    await delay(2000)
  }
  await restart.first().scrollIntoViewIfNeeded({ timeout: 5000 })
  return press(restart)
}

/** Answers every question with Restart; returns all the window said. */
async function answerRestart(p, tag) {
  const questions = []
  const toasts = new Set()
  const readToasts = async () => {
    for (const t of await p.locator('[data-sonner-toast]').allInnerTexts()) {
      toasts.add(t.replace(/\s+/g, ' '))
    }
  }
  for (let i = 0; i < 4; i++) {
    await delay(1200)
    const box = p.locator('[role=dialog]:visible,[role=alertdialog]:visible').last()
    const text = await box.innerText({ timeout: 2000 }).catch(() => '')
    await p
      .screenshot({ path: join(LAB, `moved-${tag}-${i}.png`), timeout: 15_000 })
      .catch(() => say('no picture'))
    if (!text) {
      break
    }
    questions.push(text.replace(/\s+/g, ' '))
    if (!(await press(box.getByRole('button', { name: /^restart$/i })))) {
      break
    }
    await until(
      async () => {
        await readToasts()
        return !(await p.getByText('Restarting…').count())
      },
      90_000,
      100
    )
    await delay(700)
    await readToasts()
  }
  return { questions, toasts: [...toasts] }
}

const NOTICE = /older terminal service/i
const LOGGED = 'Restart left older terminal services running'
const asideNow = () => {
  const record = daemonFile(`daemon-v${PROTOCOL - 1}.pid`)
  return existsSync(record)
    ? Number(/"pid"\s*:\s*(\d+)/.exec(readFileSync(record, 'utf8'))?.[1])
    : 0
}

/** The current service runs on `from`; after Restart it runs on Bun. */
async function healthyRestart(p, { from, old, agent, row }) {
  const why = `Restart from ${from}`
  // A service younger than 10 s is never named.
  await delay(12_000)
  const logged = statSync(join(LAB, 'app-log.txt')).size
  const current = () => m.daemons().find((d) => d.pid !== old.pid)
  const before = current()
  verdict(before?.runtime === from, `UNANSWERED unless true: ${why} starts there`, row())
  const pressed = await pressRestartDaemon(p)
  const said = await answerRestart(p, from)
  await delay(8000)
  const text = readFileSync(join(LAB, 'app-log.txt')).subarray(logged).toString()
  say(`MOVED ${why}: ${JSON.stringify(said)}; ${row()}`)
  verdict(
    pressed && said.questions.length > 0,
    `${why}: the real Restart button asked`,
    said.questions.length
  )
  verdict(
    before && !alive(before.pid) && current()?.runtime === 'bun',
    `${why}: a new service on Bun replaced the current one`,
    `was ${before?.pid}, now ${current()?.pid}`
  )
  verdict(
    said.toasts.some((t) => /Daemon restarted\./.test(t)),
    `${why}: the usual message`,
    said.toasts.join(' | ')
  )
  verdict(
    ![...said.questions, ...said.toasts].some((t) => NOTICE.test(t)) && !text.includes(LOGGED),
    `${why}: neither question, message nor log names an older service`
  )
  verdict(alive(old.pid) && alive(agent), `${why}: the moved service and its chat run on`, row())
}

async function moved() {
  installBefore()
  const old = await serveOn('bun', ['t1'])
  const agent = await chat(old.pid)
  verdict(agent && alive(agent), 'a chat runs in the old service', agent)
  await m.quit()
  installNew()
  await m.open()
  await m.same('after the update with a chat')
  const aside = await until(() => asideNow() === old.pid, 60_000)
  const row = () =>
    `old ${old.pid} ${alive(old.pid)}, chat ${agent} ${alive(agent)}, record ${asideNow()}, services ${JSON.stringify(m.daemons())}`
  verdict(
    aside && alive(old.pid) && alive(agent) && m.daemons().length === 2,
    'UNANSWERED unless true: the old service moved aside with its chat',
    row()
  )
  verdict(
    await until(() => versions().includes(NEW), 240_000, 1000),
    `${NEW} has its own Bun file before Restart`
  )
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const p = browser
    .contexts()[0]
    .pages()
    .find((x) => !/devtools/.test(x.url()))
  for (const from of ['node', 'bun']) {
    await healthyRestart(p, { from, old, agent, row })
  }
  await browser.close()
  m.forget()
  await m.term('after')
}

const part = process.argv[2]
say(`#### hourly ${part} ${NEW} on macOS ${sh('sw_vers -productVersion')} ${process.arch}`)
try {
  await { panes, cleanup, moved }[part]()
} catch (e) {
  verdict(false, `${part} ended early`, e.stack)
}
await m.stopEverything()
sh(`cp -R "${UD}/logs" "${LAB}/logs-${part}" 2>/dev/null`)
say(`hourly ${part}: ${m.failures() ? `${m.failures()} FAILED` : 'all passed'}`)
process.exit(m.failures() ? 1 : 0)
