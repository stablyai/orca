// SCRATCH, CI only: bun-app.mjs <fresh|update|crash|frozen|reboot|downloads|freeze>. NEW is the signed adhoc build, OLD published 1.4.324.
import { spawn as spawnLoad } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, renameSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { createHash } from 'node:crypto'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { dump } from './inside.mjs'
import * as m from './mac-app.mjs'
const { LAB, HOME, UD, DOMAIN, WORK, asset, say, verdict, sh, until, exact, alive, terms, file, got } = m
const OLD = process.env.OLD || '1.4.326',
  NEW = process.env.NEW
const served = NEW.includes('-')
const has = served && existsSync(join(LAB, 'dl', NEW, asset))
const good = has && readFileSync(join(LAB, 'dl', NEW, asset)),
  sum = has && readFileSync(join(LAB, 'dl', NEW, `${asset}.sha256`))
let altered
let mode = has ? 'good' : 'missing',
  asked = 0
const srv = createServer((q, r) => {
  asked++
  if (mode === 'altered') {
    return void r.end(q.url.endsWith('.sha256') ? altered.sums : altered.packed)
  }
  if (mode === 'missing') {
    r.statusCode = 404
    return void r.end()
  }
  if (q.url.endsWith('.sha256')) {
    return void r.end(sum)
  }
  if (mode === 'corrupt') {
    const b = Buffer.from(good)
    b[b.length >> 1] ^= 0xff
    r.setHeader('content-length', b.length)
    return void r.end(b)
  }
  r.setHeader('content-length', good.length)
  if (mode === 'cut off') {
    return void r.write(good.subarray(0, good.length >> 1), () =>
      setTimeout(() => r.destroy(), 200)
    )
  }
  r.end(good)
})
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok))
// A published release is fetched from its real address.
const own = () => m.serveHelper(served ? `http://127.0.0.1:${srv.address().port}/${asset}` : '')
own()
/** Published, so its own Bun file comes from its real address. */
const BEFORE = '1.4.327'
const before = () => {
  m.serveHelper('')
  m.install(BEFORE)
}

const markers = () => sh(`ls "${UD}/runtime/bun-aot-failures" 2>/dev/null`)
const shells = () => Object.values(terms).map((x) => x.pid)
const living = () => `${shells().filter(alive).length} of ${shells().length}`
const project = () => m.cli(['repo', 'add', '--path', WORK, '--json'])
async function on(runtime, why) {
  const d = await m.only(runtime)
  verdict(d.runtime === runtime, `${why}: the daemon runs on ${runtime}`, JSON.stringify(d))
  return d
}
const marked = async (why) =>
  verdict(
    new RegExp(`${m.mine}(?!-x64)`).test((await until(markers, 15_000)) ?? ''),
    `${why}: the marker is written`,
    markers() || 'none'
  )
const unmarked = (why) => verdict(!markers(), `${why}: no marker`, markers() || 'none')
/** A new profile whose terminals run on `runtime`; both have the helper on disk. */
async function serveOn(runtime, names, settings = {}, env = {}) {
  m.forget()
  await m.profile(settings)
  m.policy(1000, false)
  await m.open(env)
  project()
  await m.term('first')
  await on('node', 'before the download')
  // An adhoc build has no Bun file to fetch.
  if (runtime === 'bun' || !NEW.includes('adhoc')) await m.download()
  if (runtime === 'node') {
    await m.quit()
    m.policy(1001, true)
    await m.open(env)
  }
  m.forget()
  await m.restart()
  for (const n of names) {
    await m.term(n)
  }
  return on(runtime, 'start')
}
async function ctrlC(name, runtime, times = 20) {
  const took = []
  for (let n = 0; n < times; n++) {
    await m.type(name, `/usr/bin/yes orca-${n}`)
    await delay(1500)
    const t = Date.now()
    m.cli(['terminal', 'send', '--terminal', terms[name].handle, '--text', '\x03', '--json'])
    const stopped = await until(
      () => sh(`/usr/bin/pgrep -P ${terms[name].pid} -x yes`) === '',
      5000,
      50
    )
    if (stopped) {
      took.push(Date.now() - t)
    } else {
      sh(`/usr/bin/pkill -P ${terms[name].pid} -x yes`)
    }
  }
  const f = `ctrlc-${runtime}`
  await m.type(name, `echo ok > ${file(f)}`)
  verdict(
    took.length === times && (await until(() => got(f), 30_000)),
    `${runtime}: Ctrl+C stops endless output ${took.length} of ${times} times, then typing works`,
    `${took.join(' ')} ms`
  )
}
async function fresh() {
  m.install(NEW)
  await m.profile()
  m.policy(1000, false)
  await m.open()
  project()
  await m.term('a')
  const node = await on('node', 'before the download')
  await m.identity(node, 'node')
  await m.heavy('a', 'node')
  await ctrlC('a', 'node')
  await m.download()
  verdict((await m.only()).pid === node.pid, 'the download does not touch the running daemon')
  await m.same('after the download')
  m.forget()
  verdict(await m.restart(), 'Restart terminals works')
  for (const n of ['b', 'c']) {
    await m.term(n)
  }
  const bun = await on('bun', 'after the restart')
  await m.identity(bun, 'bun')
  await m.heavy('b', 'bun')
  await ctrlC('b', 'bun')
  await m.quit()
  await delay(20_000)
  verdict(alive(bun.pid) && shells().every(alive), 'daemon and shells outlive the app')
  await m.open()
  await m.same('quit and reopen')
  verdict((await m.only()).pid === bun.pid, 'the same Bun daemon serves on')
  process.kill(exact(m.appPid()), 'SIGKILL')
  await delay(3000)
  await m.open()
  await m.same('the app was killed')
  unmarked('quit, reopen and a killed app')
  await m.quit()
  m.policy(1001, true)
  await m.open()
  await m.same('switch off')
  verdict((await m.only()).pid === bun.pid, 'switch off keeps the running daemon')
  m.forget()
  await m.restart()
  await m.term('e')
  await on('node', 'switch off and a restart of terminals')
  // A Bun copy that breaks after its checks.
  await m.quit()
  m.policy(1002, false)
  await m.open()
  await m.download()
  await m.quit()
  const copy = join(m.ready()[0], '..')
  const exe = join(copy, 'app.noindex/Orca Agents.app/Contents/MacOS/Orca Agents')
  writeFileSync(exe, '#!/bin/sh\ntrap "" TERM\nwhile :; do sleep 1; done\n')
  chmodSync(exe, 0o755)
  const s = statSync(exe)
  const [v] = readFileSync(join(copy, 'ready-for'), 'utf8').split('\n')
  writeFileSync(join(copy, 'ready-for'), `${v}\n${s.ino}-${s.size}-${s.mtimeMs}`)
  await m.open()
  m.forget()
  const t = Date.now()
  await m.restart()
  await m.term('f')
  await on('node', 'a Bun daemon that hangs at its start')
  say(`hung start: ${Date.now() - t} ms with the restart and the terminal`)
  await marked('hung start')
  await m.quit()
  await m.open()
  await m.same('after the hung start')
  m.forget()
  await m.restart()
  await m.term('g')
  await on('node', 'hung start, after another app start')
}
async function update() {
  m.install(OLD)
  await m.profile()
  await m.open()
  project()
  await m.term('a')
  await m.term('b')
  await m.identity(await on('node', OLD), `${OLD} node`)
  await m.type('b', `for i in $(seq 1 100000); do echo $i > ${file('tick')}; sleep 1; done`)
  await delay(3000)
  const { b } = terms
  delete terms.b
  await m.quit()
  m.policy(1000, false)
  m.install(NEW)
  const loop = async (why) => {
    const n = Number(got('tick'))
    await delay(4000)
    verdict(
      alive(b.pid) && Number(got('tick')) > n,
      `${why}: a running loop goes on`,
      `${n} then ${got('tick')}`
    )
  }
  await m.open()
  await m.same(`${OLD} to the new build`)
  say('daemon after the update:', JSON.stringify(await m.only()))
  await loop('update')
  await m.download()
  for (const n of [1, 2]) {
    await m.quit()
    await m.open()
    await m.same(`start ${n} with the helper`)
    say(`daemon at start ${n} with the helper:`, JSON.stringify(await m.only()))
    await loop(`start ${n} with the helper`)
  }
  await m.term('new')
  await m.heavy('new', 'updated')
  unmarked('update')
  m.forget()
  await m.restart()
  await m.term('z')
  await on('bun', 'terminals restarted after the update')
}
/** One crash of the running daemon while the app is open. */
async function crash() {
  m.install(NEW)
  for (const signal of ['SIGKILL', 'SIGSEGV']) {
    for (const runtime of ['node', 'bun']) {
      const d = await serveOn(runtime, ['k1', 'k2'])
      const why = `${signal} of ${runtime}`
      process.kill(exact(d.pid), signal)
      const t = Date.now()
      const next = await until(() => m.daemons().find((x) => x.pid !== d.pid), 60_000, 100)
      verdict(next, `${why}: a daemon answers within 60 s`, `${Date.now() - t} ms`)
      await delay(5000)
      say(`${why}: shells alive ${living()}`)
      m.forget()
      await m.term('after')
      await on('node', why)
      await (runtime === 'bun' ? marked(why) : unmarked(why))
      await m.quit()
      await m.open()
      await m.same(`${why}, app opened again`)
      m.forget()
      await m.restart()
      await m.term('later')
      await on('node', `${why}, after another app start`)
      await m.quit()
      await m.stopEverything()
    }
  }
}
/** What the window says, as text and as a picture. */
async function seen(why) {
  const r = await m.page('document.body.innerText', 20_000)
  say(`SEEN ${why}: ${JSON.stringify((r.value ?? r.error ?? '').replace(/\s+/g, ' ').slice(0, 1500))}`)
  const s = await m.page('window.api.pty.management.listSessions()', 30_000)
  say(`SESSIONS ${why}: ${JSON.stringify(s).slice(0, 900)}`)
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333').catch(() => null)
  const p = browser?.contexts()[0].pages().find((x) => !/devtools/.test(x.url()))
  await p?.screenshot({ path: join(LAB, `seen-${why.replace(/\W+/g, '-')}.png`), timeout: 15_000 }).catch((e) => say('no picture', e.message.slice(0, 200)))
  await browser?.close()
}
/** ps, because kill(pid, 0) refuses root's `login`. */
const here = (pid) => sh(`/bin/ps -o pid= -p ${exact(pid)}`) !== ''
const processes = (root) => {
  const all = sh('/bin/ps axww -o pid=,ppid=,user=,args=').split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean)
  const found = [root]
  for (let i = 0; i < found.length; i++) found.push(...all.filter((x) => Number(x[2]) === found[i]).map((x) => Number(x[1])))
  return all.filter((x) => found.includes(Number(x[1]))).map((x) => ({ pid: Number(x[1]), parent: Number(x[2]), user: x[3], args: x[4].replaceAll(UD, 'UD').slice(0, 330) }))
}
const ended = (list) => JSON.stringify(list.filter((x) => !here(x.pid)).map((x) => `${x.pid} ${x.args.slice(0, 160)}`))
async function frozen() {
  m.install(NEW)
  for (const runtime of ['node', 'bun']) {
    const d = await serveOn(runtime, ['z1', 'z2'])
    process.kill(exact(d.pid), 'SIGSTOP')
    await delay(60_000)
    say(`${runtime} frozen 60 s, app open: ${JSON.stringify(m.daemons())}, shells ${living()}`)
    if (alive(d.pid)) {
      process.kill(exact(d.pid), 'SIGCONT')
    }
    await delay(5000)
    say(`${runtime} thawed: shells ${living()}, marker ${markers() || 'none'}`)
    await m.same(`${runtime} thawed`)
    await m.quit()
    const last = await m.only()
    const before = processes(last.pid)
    say(`PROCESSES ${runtime} frozen, before: ${JSON.stringify(before)}`)
    process.kill(exact(last.pid), 'SIGSTOP')
    const t = Date.now()
    await m.open()
    say(`${runtime} frozen, app closed: shells ${living()} after the start`)
    m.forget()
    await seen(`${runtime} frozen, first seconds`)
    await m.term('after')
    await seen(`${runtime} frozen, after a new terminal was asked for`)
    verdict(
      Date.now() - t < 90_000,
      `${runtime} frozen: a terminal works within 90 s`,
      `${Date.now() - t} ms`
    )
    // Since v1.4.327 a silent service is kept until Restart, because it may still run terminals.
    const kept = m.daemons()
    verdict(alive(last.pid) && kept.length === 1 && kept[0].pid === last.pid, `${runtime} frozen: the service is kept until Restart`, JSON.stringify(kept))
    verdict(before.every((x) => here(x.pid)), `${runtime} frozen: none of its processes has ended`, ended(before))
    unmarked(`${runtime} frozen, before Restart`)
    await m.quit()
    await m.open()
    m.forget()
    await m.restart()
    await m.term('later')
    verdict(!alive(last.pid), `${runtime} frozen: Restart ends the silent service`, last.pid)
    say(`PROCESSES ${runtime} frozen, ended by Restart: ${ended(before)}`)
    await on('node', `${runtime} frozen, after Restart`)
    if (runtime === 'bun') await marked('bun frozen, after Restart')
    else unmarked('node frozen, after Restart')
    if (alive(last.pid)) {
      process.kill(exact(last.pid), 'SIGKILL')
    }
    await m.quit()
    await m.stopEverything()
  }
}
/** What someone with a frozen service sees and can press. The clock starts when Orca is opened. */
async function look() {
  m.install(NEW)
  for (const runtime of ['bun', 'node']) {
    const d = await serveOn(runtime, ['w1', 'w2'])
    m.cli(['terminal', 'switch', '--terminal', terms.w2.handle, '--json'])
    await delay(5000)
    await m.quit()
    process.kill(exact(d.pid), 'SIGSTOP')
    const t = Date.now()
    await m.open()
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
    const p = browser.contexts()[0].pages().find((x) => !/devtools/.test(x.url()))
    let n = 0
    const shot = async (what) => {
      const at = Math.round((Date.now() - t) / 1000)
      const text = await p.evaluate(() => ({
        body: document.body.innerText.replace(/\s+/g, ' ').slice(0, 2500),
        toasts: [...document.querySelectorAll('[data-sonner-toast],[role=alert],[role=status],[role=dialog],[role=alertdialog]')].map((e) => e.innerText.replace(/\s+/g, ' ').slice(0, 600)),
        buttons: [...document.querySelectorAll('button')].filter((e) => e.checkVisibility() && /restart|retry|session|again/i.test(e.innerText)).map((e) => e.innerText)
      })).catch((e) => ({ error: e.message.slice(0, 200) }))
      say(`LOOK ${runtime} ${at} s, ${what}: ${JSON.stringify(text)}`)
      await p.screenshot({ path: join(LAB, `look-${runtime}-${String(n++).padStart(2, '0')}-${at}s.png`), timeout: 15_000 }).catch((e) => say('no picture', e.message.slice(0, 200)))
    }
    const click = (name, scope = p) => scope.getByRole('button', { name }).first().click({ timeout: 4000 }).then(() => true, () => false)
    await click(/not now/i)
    await click(/got it/i)
    await p.getByText('master', { exact: true }).first().click({ timeout: 4000 }).catch(() => say('LOOK no workspace row'))
    for (const s of [30, 45, 50, 55, 60, 65, 70, 75]) {
      await delay(Math.max(0, t + s * 1000 - Date.now()))
      await shot('waiting')
    }
    say(`LOOK ${runtime}: shells ${living()}, services ${JSON.stringify(m.daemons())}`)
    let way = 'the button in the window'
    if (!(await click(/^restart (daemon|service)$/i))) {
      way = 'Settings, Terminal, Manage Sessions'
      await p.keyboard.press('Meta+,')
      await delay(2000)
      await p.getByRole('button', { name: /^terminal$/i }).first().click({ timeout: 4000 }).catch(() => say('LOOK no Terminal page'))
      await delay(1500)
      await p.getByText(/manage sessions/i).first().scrollIntoViewIfNeeded({ timeout: 4000 }).catch(() => say('LOOK no Manage Sessions'))
      await shot('Manage Sessions')
      say(`LOOK ${runtime}: pressed Restart daemon there: ${await click(/^restart daemon$/i)}`)
    }
    say(`LOOK ${runtime}: way in: ${way}`)
    const pressed = Date.now()
    for (let i = 0; i < 3; i++) {
      await delay(1500)
      await shot('question')
      const box = p.locator('[role=dialog],[role=alertdialog]').last()
      if (!(await click(/^restart$/i, box))) {
        break
      }
      await delay(1000)
      await shot('after Restart was confirmed')
      await until(async () => !(await p.getByText('Restarting…').count()), 90_000, 250)
      say(`LOOK ${runtime}: answer ${i + 1} settled ${Date.now() - pressed} ms after the first press`)
    }
    await shot('done')
    say(`LOOK ${runtime}: Restart took ${Date.now() - pressed} ms, frozen service gone: ${!alive(d.pid)}, now ${JSON.stringify(m.daemons())}, marker ${markers() || 'none'}`)
    await browser.close()
    m.forget()
    await m.term('after')
    if (alive(d.pid)) {
      process.kill(exact(d.pid), 'SIGKILL')
    }
    await m.quit()
    await m.stopEverything()
  }
}
/** RULE.txt PANES. */
async function panes() {
  m.install(NEW)
  const fix = process.env.FIX === '1'
  // A build of the PR has no Bun file: there the silent Bun service is v1.4.327's.
  for (const runtime of ['node', 'bun']) {
    for (const how of ['silent', 'recovers', ...(fix && runtime === 'node' ? ['dismissed'] : [])]) {
      const why = `${NEW} on ${runtime}, ${how}`
      const over = fix && runtime === 'bun'
      if (over) before()
      const d = await serveOn(runtime, ['w1', 'w2'])
      m.cli(['terminal', 'switch', '--terminal', terms.w2.handle, '--json'])
      await delay(5000)
      const w2 = terms.w2.pid
      await m.quit()
      if (over) {
        m.install(NEW)
        own()
      }
      process.kill(exact(d.pid), 'SIGSTOP')
      const t = Date.now(), s = (from = t) => Math.round((Date.now() - from) / 100) / 10
      await m.open()
      const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
      const p = browser.contexts()[0].pages().find((x) => !/devtools/.test(x.url()))
      let n = 0
      const shot = async (what) => {
        say(`PANES ${why}, ${s()} s, ${what}: ${await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 1500)).catch((e) => e.message.slice(0, 200))}`)
        await p.screenshot({ path: join(LAB, `panes-${fix ? 'fix' : 'base'}-${runtime}-${how}-${n++}.png`), timeout: 15_000 }).catch(() => say('no picture'))
      }
      const click = (name, scope = p) => scope.getByRole('button', { name }).first().click({ timeout: 4000 }).then(() => true, () => false)
      const issue = () => p.getByText('Terminal issue').count()
      const typed = async (what) => {
        const f = file(`pane-${n}`)
        rmSync(f, { force: true })
        const from = Date.now()
        const ok = await until(async () => {
          await p.locator('.xterm-helper-textarea:visible').last().focus({ timeout: 1000 }).catch(() => {})
          await p.keyboard.type(`echo $$ > ${f}`)
          await p.keyboard.press('Enter')
          await delay(700)
          return existsSync(f)
        }, 20_000, 300)
        say(`PANES ${why}, ${what}: pane takes typing ${Boolean(ok)}, shell ${got(`pane-${n}`)}, was ${w2}, after ${s(from)} s`)
        return ok ? Number(got(`pane-${n}`)) : 0
      }
      await click(/not now/i)
      await click(/got it/i)
      await p.getByText('master', { exact: true }).first().click({ timeout: 4000 }).catch(() => say('PANES no workspace row'))
      verdict(Boolean(await until(issue, 120_000, 250)), `${why}: the pane shows its message`, `${s()} s`)
      await delay(700)
      await shot('message')
      const said = await p.evaluate(() => document.body.innerText)
      const box = await until(() => p.getByRole('button', { name: /^restart service$/i }).count(), 40_000, 250)
      const boxAt = s()
      await shot('Restart service')
      if (fix) {
        verdict(/isn.t responding/.test(said) && /may still be running/.test(said) && !/Quit and reopen/i.test(said), `${why}: the message names the silent service and not "Quit and reopen"`)
      }
      if (how === 'dismissed') {
        await p.locator('div', { has: p.getByText('Terminal issue') }).getByRole('button', { name: /^dismiss$/i }).last().click({ timeout: 4000 }).catch(() => say('PANES no close button'))
        await until(async () => !(await issue()), 5000, 200)
        verdict(!(await issue()), `${why}: the pane's message is closed`)
      }
      verdict(Boolean(box) && (await click(/^restart service$/i)), `${why}: Restart service is offered`, `${boxAt} s`)
      const pressed = Date.now()
      const dialog = p.locator('[role=dialog],[role=alertdialog]').last()
      await dialog.waitFor({ timeout: 10_000 }).catch(() => {})
      await shot('question 1')
      if (how === 'recovers') {
        process.kill(exact(d.pid), 'SIGCONT')
        await delay(3000)
      }
      let questions = 1
      const answered = Date.now()
      await click(/^restart$/i, dialog)
      await delay(500)
      await until(async () => !(await p.getByText('Restarting…').count()), 90_000, 100)
      let second = await click(/^cancel$/i, p.locator('[role=dialog]:visible,[role=alertdialog]:visible').last().filter({ hasText: /restart/i })) ? 'cancelled' : null
      if (second) questions++
      const settled = s(answered)
      await shot(second ? 'second question, cancelled' : 'settled')
      if (how === 'recovers') {
        if (fix) {
          say(`PANES ${why}: services ${JSON.stringify(m.daemons())}, was ${d.pid}`)
          verdict(second && (alive(d.pid) || (over && m.daemons().length === 1)) && living() === `${shells().length} of ${shells().length}`, `${why}: a second question came and nothing had ended`, `${living()} ${alive(d.pid)}`)
          await until(async () => !(await issue()), 15_000, 250)
          const needed = Boolean(await issue())
          if (needed) await click(/^retry$/i)
          verdict((await typed('Retry')) === w2, `${why}: after Cancel the pane has its same shell again`)
          verdict(!needed, `${why}: and that without Retry`)
        } else {
          say(`PANES ${why}: after Cancel the message is there: ${Boolean(await issue())}, service alive ${alive(d.pid)}, Retry pressed ${await click(/^retry$/i)}`)
          await typed('Retry')
        }
      } else if (fix) {
        verdict(!second && !alive(d.pid), `${why}: one question, the silent service is gone`, `${questions} questions, ${settled} s`)
        if (over) verdict(markers().includes(BEFORE) && !markers().includes(NEW), `${why}: the hang marks ${BEFORE} only`, markers() || 'none')
        const shell = await typed('no Retry')
        const total = s(pressed)
        verdict(shell && shell !== w2 && !(await issue()), `${why}: the pane works again by itself and its message is gone`, `${total} s after Restart service`)
        verdict(total <= 25, `${why}: from Restart service to a working pane in at most 25 s`, `${total} s`)
      } else {
        // As today: answer the second question too, then see what Retry does.
        await until(() => p.getByRole('button', { name: /^restart service$/i }).count(), 90_000, 250)
        await click(/^restart service$/i)
        for (let i = 0; i < 3 && alive(d.pid); i++) {
          await delay(1000)
          await click(/^restart$/i, p.locator('[role=dialog],[role=alertdialog]').last())
          await delay(500)
          await until(async () => !(await p.getByText('Restarting…').count()), 90_000, 100)
        }
        await delay(5000)
        say(`PANES ${why}: after Restart the pane still shows its message: ${Boolean(await issue())}`)
        await shot('after Restart')
        if (await issue()) {
          say(`PANES ${why}: Retry pressed ${await click(/^retry$/i)}`)
          await delay(3000)
        }
        await typed('Retry')
      }
      await shot('end')
      await browser.close()
      m.forget()
      if (alive(d.pid)) process.kill(exact(d.pid), 'SIGKILL')
      await m.quit()
      await m.stopEverything()
    }
  }
}
/** RULE.txt OLDER. */
async function older() {
  const fix = process.env.FIX === '1'
  const OLDEST = '1.4.313'
  const sock = join(UD, 'daemon', 'daemon-v74.sock'), away = join(UD, 'lab-daemon-v74.sock')
  const at = (v) => {
    const f = join(UD, 'daemon', `daemon-v${v}.pid`)
    const pid = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).pid : 0
    return m.daemons().find((d) => d.pid === pid) ?? { pid: 0, runtime: 'none' }
  }
  const rows = [['H healthy', 'node'], ['S1 silent', 'node'], ['S1 silent', 'bun'], ['S2 silent, back late', 'node'], ['S3 silent, older one found', 'node']]
  // S3 with v1.4.327 in the same job is what the PR's Restart is compared with.
  if (fix) rows.splice(4, 0, ['S3 silent, older one found', 'node', BEFORE])
  const only = process.env.HANG_EXTRA
  if (only && only !== '0') rows.splice(0, rows.length, ...rows.filter(([row]) => row.startsWith(only)))
  let today = null
  for (const [row, runtime, app = NEW] of rows) {
    const judged = fix && app === NEW
    const judge = (ok, name, d) => (judged ? verdict(ok, name, d) : say(`OLDER control: ${ok ? 'yes' : 'no'}: ${name} | ${d ?? ''}`))
    const use = () => (app === BEFORE ? before() : (m.install(app), own()))
    const why = `${app}, ${row}, own on ${runtime}`, kind = row.slice(0, 2)
    try {
      // The older service with terminal A.
      m.forget()
      m.install(OLDEST)
      m.serveHelper('')
      await m.profile()
      m.policy(1000, true)
      await m.open()
      project()
      await m.term('A')
      const old = at(74), A = terms.A.pid
      if (!verdict(old.pid && existsSync(sock), `${why}: v${OLDEST} serves A on protocol 74`, JSON.stringify(old))) continue
      await delay(5000)
      await m.quit()
      // Orca's own service with terminal B.
      if (runtime === 'bun') {
        before()
        m.policy(1001, false)
        await m.open()
        await m.download()
        await m.quit()
        await until(() => !at(75).pid, 60_000, 1000)
        await m.open()
      } else {
        use()
        m.policy(1001, true)
        await m.open()
      }
      await m.term('B')
      const mine = at(75), B = terms.B.pid
      verdict(mine.pid && mine.runtime === runtime && alive(old.pid) && alive(A), `${why}: both services run, own one on ${runtime}`, JSON.stringify([old, mine]))
      m.cli(['terminal', 'switch', '--terminal', terms.A.handle, '--json'])
      await delay(6000)
      await m.quit()
      use()
      const missed = kind !== 'S3'
      if (missed) renameSync(sock, away)
      const back = () => existsSync(away) && renameSync(away, sock)
      const silent = kind !== 'H '
      if (silent) process.kill(exact(mine.pid), 'SIGSTOP')
      const t = Date.now(), s = (from = t) => Math.round((Date.now() - from) / 100) / 10
      const from = readFileSync(join(LAB, 'app-log.txt')).length
      await m.open()
      const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
      const p = browser.contexts()[0].pages().find((x) => !/devtools/.test(x.url()))
      let n = 0
      const shot = async (what) => {
        say(`OLDER ${why}, ${s()} s, ${what}: ${await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 1500)).catch((e) => e.message.slice(0, 200))}`)
        await p.screenshot({ path: join(LAB, `older-${judged ? 'fix' : 'base'}-${kind.trim()}-${runtime}-${n++}.png`), timeout: 15_000 }).catch(() => say('no picture'))
      }
      const click = (name, scope = p) => scope.getByRole('button', { name }).first().click({ timeout: 4000 }).then(() => true, () => false)
      const issue = () => p.getByText('Terminal issue').filter({ visible: true }).count()
      const tab = async (name) => {
        m.cli(['terminal', 'switch', '--terminal', terms[name].handle, '--json'])
        await p.getByText(name, { exact: true }).first().click({ timeout: 4000 }).catch(() => say(`OLDER no tab ${name}`))
        await delay(1500)
      }
      let k = 0
      /** The shell that takes what is typed in the visible pane, 0 for none. */
      const typed = async (ms = 20_000) => {
        const f = file(`older-${kind.trim()}-${runtime}-${k}`), name = `older-${kind.trim()}-${runtime}-${k++}`
        rmSync(f, { force: true })
        // Keys typed while a pane is restored can be lost in part, and half a line is another command.
        const restored = await until(async () => !(await p.getByText('Restoring terminal').filter({ visible: true }).count()), ms, 250)
        if (!restored) say(`OLDER ${why}: the pane still says Restoring terminal after ${ms} ms`)
        await delay(1000)
        await until(async () => {
          await p.locator('.xterm-helper-textarea:visible').last().focus({ timeout: 1000 }).catch(() => {})
          await p.keyboard.press('Control+C')
          await p.keyboard.type(`echo $$ > ${f}`)
          await p.keyboard.press('Enter')
          await delay(700)
          return Number(got(name)) > 0
        }, ms, 300)
        return Number(got(name)) || 0
      }
      const nothingEnded = () => [old.pid, A, mine.pid, B].every(alive)
      const state = () => `older ${old.pid} ${alive(old.pid)}, A ${A} ${alive(A)}, own ${mine.pid} ${alive(mine.pid)}, B ${B} ${alive(B)}; shells ${shellsNow().map((x) => x.pid)}; services ${m.daemons().map((d) => `${d.pid} ${d.runtime}`)}`
      const count = shellsNow().length
      await click(/not now/i)
      await click(/got it/i)
      await p.getByText('master', { exact: true }).first().click({ timeout: 4000 }).catch(() => say('OLDER no workspace row'))
      await tab('A')
      if (kind === 'S3') {
        await delay(20_000)
        await shot('A')
        const a = await typed(60_000)
        judge(a === A, `${why}: A has its same shell without a click`, `${A} -> ${a}, ${state()}`)
        await tab('B')
        judge(Boolean(await until(issue, 90_000, 250)), `${why}: B shows a message`, `${s()} s`)
        await shot('B')
        await click(/^retry$/i)
        await delay(15_000)
        await shot('B after Retry')
        judge(nothingEnded() && shellsNow().length === count, `${why}: Retry on B ends nothing and starts no second shell`, `${count} shells before, ${state()}`)
      } else {
        judge(Boolean(await until(issue, 120_000, 250)), `${why}: A shows its message`, `${s()} s`)
        await delay(700)
        await shot('A')
        if (kind !== 'S2') back()
        await click(/^retry$/i)
        await until(async () => !(await issue()), 20_000, 250)
        await shot('A after Retry')
        const held = await issue()
        const a = held ? 0 : await typed()
        if (kind === 'H ') {
          judge(a === A, `${why}: Retry finds the older service, A has its same shell`, `${A} -> ${a || 'message'}, ${state()}`)
          judge(nothingEnded() && shellsNow().length === count, `${why}: nothing ended, no second shell`, `${count} shells before, ${state()}`)
          await tab('B')
          const b = await typed()
          judge(b === B, `${why}: B still has its same shell`, `${B} -> ${b}`)
        } else {
          judge(held || a === A, `${why}: Retry on A while silent gives its message or its same shell`, `${A} -> ${a || 'message'}`)
          judge(nothingEnded() && shellsNow().length === count, `${why}: nothing ended before the question, no second shell`, `${count} shells before, ${state()}`)
        }
      }
      if (silent) {
        const pressed = Date.now()
        const box = await until(() => p.getByRole('button', { name: /^restart (service|daemon)$/i }).count(), 90_000, 250)
        judge(Boolean(box) && (await click(/^restart (service|daemon)$/i)), `${why}: Restart service is offered`, `${s()} s`)
        let questions = 0, named = ''
        for (let i = 0; i < 3; i++) {
          const dialog = p.locator('[role=dialog]:visible,[role=alertdialog]:visible').filter({ hasText: /restart/i }).last()
          if (!(await dialog.waitFor({ timeout: 10_000 }).then(() => true, () => false))) break
          await delay(700)
          await shot(`question ${i + 1}`)
          named += ` ${(await dialog.innerText().catch(() => '')).replace(/\s+/g, ' ')}`
          if (i === 0) judge(nothingEnded(), `${why}: nothing has ended while the question is open`, state())
          if (!(await click(/^restart$/i, dialog))) break
          questions++
          await delay(500)
          await until(async () => !(await p.getByText('Restarting…').count()), 90_000, 100)
          if (!alive(mine.pid)) break
        }
        const settled = s(pressed)
        await shot('settled')
        say(`OLDER ${why}: ${questions} questions, settled ${settled} s after the button, ${state()}; asked:${named}`)
        if (kind !== 'S3') {
          judge(questions === 1 && !alive(mine.pid), `${why}: one question, the frozen service is gone`, `${questions}, ${state()}`)
          judge(alive(old.pid) && alive(A), `${why}: the older service and A live after the restart`, state())
          await tab('A')
          await delay(3000)
          if (kind === 'S2') {
            await shot('A before its service is back')
            say(`OLDER ${why}: A shows its message: ${Boolean(await issue())}`)
            back()
          }
          const needed = Boolean(await issue())
          if (needed) {
            await click(/^retry$/i)
            await until(async () => !(await issue()), 20_000, 250)
          }
          const a = await typed()
          await shot('A in the end')
          judge(a === A && !(await issue()), `${why}: A has its same shell again`, `${A} -> ${a}, Retry ${needed ? 'once' : 'not needed'}`)
          await tab('B')
          const again = Boolean(await issue())
          if (again) await click(/^retry$/i)
          const b = await typed()
          judge(b && b !== B && b !== A, `${why}: B works with a new shell`, `${B} -> ${b}, Retry ${again ? 'once' : 'not needed'}`)
          // B's old shell ends a little after its service, so it is not a second shell of A.
          const others = shellsNow().map((x) => x.pid).filter((x) => x !== B && x !== b)
          judge(alive(old.pid) && others.length === 1 && others[0] === A, `${why}: exactly one shell for A in the end`, `${others}, ${state()}`)
          const ended = await until(() => !alive(B), 120_000, 1000)
          say(`OLDER ${why}: B's old shell ${ended ? 'ended' : 'still lives'} ${s(pressed)} s after the button`)
        } else {
          await tab('A')
          await delay(8000)
          const now = { older: alive(old.pid), A: alive(A), questions }
          const saysTerminals = /open terminals|terminals and agents/i.test(named)
          judge(questions > 0 && (now.A || saysTerminals) && (alive(B) || saysTerminals) && (now.older || !now.A), `${why}: nothing ended that the question didn't name`, `${state()}; asked:${named}`)
          if (app === BEFORE) today = now
          else if (judged) verdict(today && (now.older || !today.older) && (now.A || !today.A) && questions <= today.questions, `${why}: Restart is no worse than ${BEFORE} in the same job`, `${JSON.stringify(today)} -> ${JSON.stringify(now)}`)
          const a = (await issue()) ? 0 : await typed()
          say(`OLDER ${why}: after Restart A has shell ${a || 'none, a message'}, was ${A}; ${state()}`)
        }
      }
      await shot('end')
      const log = readFileSync(join(LAB, 'app-log.txt')).subarray(from).toString()
      say(`OLDER ${why}, log: ${log.split('\n').filter((l) => /rescan|older|silent|\[daemon\]/i.test(l)).slice(0, 25).join(' / ').slice(0, 2500)}`)
      await browser.close()
      if (alive(mine.pid)) process.kill(exact(mine.pid), 'SIGKILL')
    } catch (e) {
      verdict(false, `${why}: the script ended early`, e.stack)
    }
    m.forget()
    await m.quit()
    await m.stopEverything()
  }
}
async function reboot() {
  m.install(NEW)
  for (const how of ['orderly', 'power cut']) {
    const d = await serveOn('bun', ['r1', 'r2'])
    const old = shells()
    if (how === 'orderly') {
      await m.quit()
      process.kill(exact(d.pid), 'SIGTERM')
      verdict(await until(() => !alive(d.pid), 10_000, 50), 'orderly: the daemon ends on SIGTERM')
    } else {
      process.kill(exact(m.appPid()), 'SIGKILL')
      process.kill(exact(d.pid), 'SIGKILL')
    }
    sh(`/bin/launchctl bootout ${DOMAIN}/${d.launchd} 2>/dev/null`)
    await m.stopEverything()
    old.filter(alive).forEach((p) => process.kill(exact(p), 'SIGKILL'))
    const records = sh(`find "${UD}" -name 'bun-daemon-run-*.json'`).split('\n').filter(Boolean)
    say(`${how}: run records left: ${records.length}`)
    verdict(records.length === (how === 'orderly' ? 0 : 1), `${how}: the run record is as expected`)
    for (const r of records) {
      const run = JSON.parse(readFileSync(r, 'utf8'))
      say(`${how}: boot id of the record: ${run.bootId}`)
      writeFileSync(r, JSON.stringify({ ...run, bootId: '00000000-0000-4000-8000-000000000001' }))
    }
    await m.open()
    m.forget()
    await m.term('back')
    await on('bun', `${how}, after the start`)
    unmarked(how)
    await m.quit()
    await m.stopEverything()
  }
}
async function downloads() {
  m.install(NEW)
  for (mode of ['missing', 'corrupt', 'cut off']) {
    asked = 0
    m.forget()
    await m.profile()
    m.policy(1000, false)
    await m.open()
    project()
    await m.term('a')
    await until(() => asked > 0, 150_000, 1000)
    await delay(25_000)
    const left = sh(`ls "${UD}/daemon-host/macos" | grep -i staging`)
    verdict(
      asked > 0 && !m.ready().length && !left,
      `${mode} helper: nothing installed, nothing left`,
      `${asked} requests ${left}`
    )
    await m.same(`${mode} helper`)
    m.forget()
    await m.restart()
    await m.term('b')
    await on('node', `${mode} helper`)
  }
}
/** Does the end of a flood reach the screen? The window is really shown, so this is for CI only. */
async function freeze() {
  m.install(NEW)
  const size = Number(process.env.FLOODS ?? 125),
    count = { node: [0, 0], bun: [0, 0] }
  const seen = `[...document.querySelectorAll('.xterm-rows')].filter((e) => e.checkVisibility()).map((e) => e.innerText.replaceAll('\\u00a0', ' ')).join('\\n')`
  const wait = (text, ms) =>
    m.page(
      `new Promise((ok) => { const t = performance.now(); const look = () => { const s = ${seen}; if (s.includes(${JSON.stringify(text)})) return ok(Math.round(performance.now() - t)); if (performance.now() - t > ${ms}) return ok('LAST ' + s.trim().split('\\n').slice(-3).join(' / ')); setTimeout(look, 50) }; look() })`,
      ms + 20_000
    )
  for (const [block, runtime] of ['node', 'bun', 'bun', 'node'].entries()) {
    const d = await serveOn(
      runtime,
      ['flood'],
      { terminalGpuAcceleration: 'off' },
      { ORCA_BACKGROUND_LAUNCH: '' }
    )
    m.cli(['terminal', 'switch', '--terminal', terms.flood.handle, '--json'])
    await delay(3000)
    const shown = await m.page('document.visibilityState')
    await m.type('flood', 'echo look-$((40+2))')
    const first = await wait('look-42', 20_000)
    if (
      !verdict(
        shown.value === 'visible' && typeof first.value === 'number',
        `${runtime} block ${block}: the terminal is on screen`,
        JSON.stringify([shown, first])
      )
    ) {
      return
    }
    const ms = []
    for (let i = 0; i < size; i++) {
      const id = `${block}x${i}`
      const begun = file(`begun-${id}`)
      if (
        !(await m.type(
          'flood',
          `echo > ${begun}; /usr/bin/seq -f %.0f 1 1000000; echo done-${id}-$((40+2))`
        ))
      ) {
        say(`${runtime} HARNESS ${id}: not sent`)
        continue
      }
      const r = await wait(`done-${id}-42`, 45_000)
      count[runtime][0]++
      if (typeof r.value === 'number') {
        ms.push(r.value)
        continue
      }
      if (sh(`ls ${begun} 2>/dev/null`) === '') {
        count[runtime][0]--
        say(`${runtime} HARNESS ${id}: never started ${JSON.stringify(r)}`)
        continue
      }
      count[runtime][1]++
      const held = JSON.stringify(
        m.cli(['terminal', 'read', '--terminal', terms.flood.handle, '--limit', '5', '--json'])
          .result ?? {}
      )
      const later = await wait(`done-${id}-42`, 15_000)
      await m.type('flood', '')
      const enter = await wait(`done-${id}-42`, 10_000)
      say(
        `${runtime} FROZEN ${id}: ${JSON.stringify({ r, read: held.includes(`done-${id}-42`), held: held.slice(-300), later, enter, seq: sh('/usr/bin/pgrep -x seq'), daemon: alive(d.pid) })}`
      )
    }
    ms.sort((a, b) => a - b)
    say(
      `${runtime} block ${block}: ${ms.length} complete, median ${ms[ms.length >> 1]} ms, max ${ms.at(-1)} ms`
    )
    await on(runtime, `block ${block} end`)
    await m.quit()
    await m.stopEverything()
  }
  say(`FREEZE ${JSON.stringify(count)}`)
}
/** Turned off on the version that is running: when do live terminals leave Bun? */
async function switchoff() {
  m.install(NEW)
  // In the running app, as the setting's own switch does; orca-data.json is only read on the first start.
  const optOut = () =>
    m.page(
      'window.api.settings.set({ experimentalBunAotRuntime: false, experimentalBunAotRuntimeOptOut: true })'
    )
  for (const how of ['kill switch', 'opted out']) {
    const bun = await serveOn('bun', ['s1', 's2'])
    if (how === 'opted out') {
      await optOut()
      await delay(5000)
      verdict((await m.only()).pid === bun.pid, `${how}, app still open: the same Bun daemon`)
      await m.same(`${how}, app still open`)
    }
    await m.quit()
    if (how === 'kill switch') {
      m.policy(1001, true)
    }
    for (const n of [1, 2]) {
      await m.open()
      if (how === 'opted out') {
        verdict(
          (await m.page('window.api.settings.get()')).value?.experimentalBunAotRuntime === false,
          `${how}: the app sees it`
        )
      }
      await m.same(`${how}, app start ${n}`)
      verdict(
        (await m.only()).pid === bun.pid,
        `${how}, app start ${n}: live terminals stay on the same Bun daemon`
      )
      await delay(70_000)
      verdict(
        alive(bun.pid) && shells().every(alive),
        `${how}, app start ${n}: a clean-up later they still do`,
        `Bun copies on disk ${m.ready().length}`
      )
      await m.quit()
    }
    // As after a restart of the computer: daemon and shells are gone, the app starts a new daemon.
    process.kill(exact(bun.pid), 'SIGTERM')
    await until(() => !alive(bun.pid), 10_000, 50)
    sh(`/bin/launchctl bootout ${DOMAIN}/${bun.launchd} 2>/dev/null`)
    shells()
      .filter(alive)
      .forEach((p) => process.kill(exact(p), 'SIGKILL'))
    m.forget()
    await m.open()
    await m.term('fresh')
    await on('node', `${how}, a new daemon after the old one ended`)
    unmarked(how)
    await delay(70_000)
    verdict(!m.ready().length, `${how}: the unused Bun copy is deleted`, m.ready().join())
    await m.same(`${how}, on Node`)
    await m.quit()
    await m.stopEverything()
  }
}
const N = 12
/** Lines of each long terminal that the renderer holds, by showing every one. */
async function lines(why, wanted) {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const held = {}
  try {
    const p = browser
      .contexts()[0]
      .pages()
      .find((x) => !/devtools/.test(x.url()))
    const list = m.cli(['terminal', 'list', '--json']).result?.terminals ?? []
    let last = `${list.length} listed`
    for (const { handle } of list) {
      m.cli(['terminal', 'switch', '--terminal', handle, '--json'])
      await delay(2000)
      const text = await until(
        () =>
          dump(p).then(
            (d) => d.lines.map((l) => l[0]).join('\n'),
            (e) => ((last = e.message), null)
          ),
        15_000
      )
      const rows = [...(text ?? '').matchAll(/T(\d+) row (\d+);/g)]
      if (rows.length) {
        held[rows[0][1]] = new Set(rows.map((r) => r[2])).size
      }
    }
    if (Object.keys(held).length < N) {
      say(`${why}: read ${Object.keys(held).length} of ${N}, last trouble: ${last}`)
    }
  } finally {
    await browser.close()
  }
  const all = Object.values(held)
  const short = all.filter((x) => x < 4900).length
  const text = `${all.length} terminals, ${short} short: ${JSON.stringify(held)}`
  if (wanted) {
    verdict(
      all.length === N && short === 0,
      `${why}: all ${N} terminals have their full scrollback`,
      text
    )
  } else {
    say(`${why}: ${text}`)
  }
}
/** The app's own updater with 12 long live terminals: Node to Bun, reopened twice, then back to Node. */
async function updater() {
  // CI only: hidden windows may hold back what a user would see.
  const shown = { ORCA_BACKGROUND_LAUNCH: '' }
  m.install(OLD)
  await m.profile()
  m.policy(1000, false, true)
  await m.open(shown)
  project()
  for (let i = 0; i < N; i++) {
    await m.term(`t${i}`)
    await m.type(`t${i}`, `clear; seq -f "T${i} row %g;" 1 8000`)
  }
  await on('node', OLD)
  await delay(5000)
  await lines(`${OLD} before any restart`, true)
  await delay(8000)
  await m.quit()
  await m.open(shown)
  await m.same(`${OLD} reopened`)
  await lines(
    `${OLD} reopened (without the scrollback fix, only to see that short ones are noticed)`
  )
  await m.type('t0', `for i in $(seq 1 100000); do echo $i > ${file('tick')}; sleep 1; done`)
  const loop = terms.t0
  delete terms.t0
  const ticks = async (why) => {
    const n = Number(got('tick'))
    await delay(4000)
    verdict(
      alive(loop.pid) && Number(got('tick')) > n,
      `${why}: a running loop goes on`,
      `${n} then ${got('tick')}`
    )
  }
  const status = async () =>
    JSON.stringify((await m.page('window.api.updater.getStatus()')).value ?? {})
  await m.page('window.api.updater.check()')
  let s = await until(
    async () => {
      const x = await status()
      return /available|downloaded|error/.test(x) && !/checking/.test(x) && x
    },
    120_000,
    2000
  )
  if (!verdict(s?.includes(NEW) && !/error/.test(s), `${OLD} offers ${NEW}`, s)) {
    return
  }
  await m.page('window.api.updater.download()')
  s = await until(
    async () => {
      const x = await status()
      return /"downloaded"|error/.test(x) && x
    },
    900_000,
    3000
  )
  if (!verdict(/"downloaded"/.test(s ?? ''), 'the update is downloaded', s)) {
    return
  }
  const early = await until(
    () => m.ready().find((r) => readFileSync(r, 'utf8').startsWith(NEW)),
    180_000,
    1000
  )
  verdict(early, `the Bun helper of ${NEW} is fetched from its real address before the update`)
  await m.same('update downloaded')
  const before = m.appPid()
  say('install:', JSON.stringify(await m.page('window.api.updater.quitAndInstall()', 60_000)))
  verdict(
    await until(
      () => sh(`/usr/bin/defaults read ${m.APP}/Contents/Info CFBundleShortVersionString`) === NEW,
      300_000,
      1000
    ),
    `the app replaced itself with ${NEW}`
  )
  await until(() => !alive(before), 60_000)
  await delay(5000)
  if (m.appPid()) {
    say(`it reopened as ${m.appPid()}`)
    await delay(10_000)
    await m.quit()
  } else {
    say('it did not reopen by itself (started by a launchd job here)')
  }
  await m.open(shown)
  const bun = await on('bun', 'the first start after the update')
  await m.identity(bun, 'bun after the update')
  await m.same('Node to Bun')
  await ticks('Node to Bun')
  await lines('Node to Bun', true)
  for (const n of [1, 2, 3]) {
    await delay(8000)
    await m.quit()
    await m.open(shown)
    await m.same(`Bun, reopened ${n}`)
    await lines(`Bun, reopened ${n}`, true)
  }
  verdict((await m.only()).pid === bun.pid, 'the same Bun daemon served all of it')
  unmarked('the update')
  await m.quit()
  // Nobody here can sign a later version, so an older one takes the terminals back to Node.
  m.policy(1001, true, true)
  m.install(OLD)
  await m.open(shown)
  await on('node', `Bun to Node (${OLD}, switch off)`)
  await m.same('Bun to Node')
  await ticks('Bun to Node')
  await delay(8000)
  await m.quit()
  m.install(NEW)
  await m.open(shown)
  await on('node', `${NEW} again, switch off`)
  await m.same('back on the new version')
  await ticks('back on the new version')
  await lines('after Bun to Node, read by the new version', true)
}
/** The daemon dies at once (kill -9). What happens to its terminal host, shells and programs, on Node and on Bun? */
async function hostcrash() {
  m.install(NEW)
  const ROUNDS = 3
  const script = join(LAB, 'program.sh')
  writeFileSync(
    script,
    'if [ "$2" = stubborn ]; then trap "" HUP TERM; fi\necho $$ > "$1"\nwhile :; do sleep 1; done\n'
  )
  const hosts = () =>
    sh('/bin/ps axww -o pid=,etime=,args= | grep "[o]rca-terminal-host --listen"')
      .split('\n')
      .filter(Boolean)
      .map((l) => Number(l.trim().split(/\s+/)[0]))
  const load = async (tag) => {
    m.forget()
    const pids = {}
    for (const kind of ['idle', 'program', 'stubborn']) {
      const name = `${tag}-${kind}`
      await m.term(name)
      pids[`${kind} shell`] = terms[name].pid
      if (kind !== 'idle') {
        rmSync(file(`${name}-p`), { force: true })
        await m.type(name, `/bin/sh ${script} ${file(`${name}-p`)} ${kind}`)
        pids[kind] = Number(await until(() => got(`${name}-p`), 20_000)) || 0
      }
    }
    return pids
  }
  /** Seconds after the crash at which each process was gone; null = still there at the end. */
  const watch = async (pids, from, ms) => {
    const gone = Object.fromEntries(Object.keys(pids).map((k) => [k, null]))
    await until(
      () => {
        for (const [k, p] of Object.entries(pids)) {
          if (gone[k] === null && !alive(p)) {
            gone[k] = Math.round((Date.now() - from) / 1000)
          }
        }
        return Object.values(gone).every((v) => v !== null)
      },
      ms,
      500
    )
    return gone
  }
  // One crash sends the next daemon to Node; without its records the next round starts on Bun again.
  const forgive = () =>
    sh(
      `find "${UD}" -name 'bun-daemon-run-*.json' -delete; rm -rf "${UD}/runtime/bun-aot-failures"`
    )
  const rows = []
  const note = (row) => (rows.push(row), say(`HOST ${JSON.stringify(row)}`))
  for (const runtime of ['node', 'bun']) {
    await serveOn(runtime, ['start'])
    await m.quit()
    for (let i = 0; i < ROUNDS * 3; i++) {
      const how = ['app stays closed', 'app opened 5 s later', 'app open'][i % 3]
      forgive()
      await m.open()
      const d = await m.only()
      if (d.runtime !== runtime) {
        await m.restart()
      }
      const pids = await load(`${runtime}${i}`)
      const daemon = await on(runtime, `${how}, before the crash`)
      const before = hosts()
      verdict(before.length === 1 && Object.values(pids).every(alive), `${how}: one host, all running`)
      if (how !== 'app open') {
        await m.quit()
      }
      const from = Date.now()
      process.kill(exact(daemon.pid), 'SIGKILL')
      const all = { host: before[0], ...pids }
      const row = { runtime, how }
      if (how === 'app stays closed') {
        row.gone = await watch(all, from, 240_000)
      } else {
        const watching = watch(all, from, 240_000)
        if (how === 'app opened 5 s later') {
          await delay(5000)
          await m.open()
        }
        m.forget()
        await m.term(`${runtime}${i}-next`)
        row.usableAfterS = Math.round((Date.now() - from) / 1000)
        const next = await m.only()
        row.next = next.runtime
        row.sameHost = hosts().includes(before[0])
        row.gone = await watching
        row.hostsAtEnd = hosts().length
        row.marker = markers() !== ''
      }
      note(row)
      await m.quit()
      await m.stopEverything()
    }
    // Crash after crash: does anything pile up?
    const seen = []
    const counts = []
    for (let i = 0; i < 10; i++) {
      forgive()
      await m.open()
      if ((await m.only()).runtime !== runtime) {
        await m.restart()
      }
      const pids = await load(`${runtime}-pile${i}`)
      const daemon = await on(runtime, `crash ${i + 1} of 10`)
      seen.push(...Object.values(pids), ...hosts())
      await m.quit()
      process.kill(exact(daemon.pid), 'SIGKILL')
      counts.push([hosts().length, [...new Set(seen)].filter(alive).length])
    }
    await delay(120_000)
    note({
      runtime,
      how: '10 crashes in a row',
      hostsAndAllAfterEach: counts,
      hosts2MinLater: hosts().length,
      all2MinLater: [...new Set(seen)].filter(alive).length
    })
    await m.stopEverything()
  }
  const of = (runtime, how) => rows.filter((r) => r.runtime === runtime && r.how === how)
  const latest = (list) => Math.max(...list.flatMap((r) => Object.values(r.gone).map((v) => v ?? 999)))
  for (const how of ['app stays closed', 'app opened 5 s later', 'app open']) {
    const [n, b] = [latest(of('node', how)), latest(of('bun', how))]
    verdict(b <= n + 10, `${how}: Bun leaves nothing longer than Node does`, `last gone: Node ${n} s, Bun ${b} s`)
  }
  const [n, b] = ['node', 'bun'].map((r) => of(r, '10 crashes in a row')[0])
  verdict(
    b.hosts2MinLater <= n.hosts2MinLater && b.all2MinLater <= n.all2MinLater,
    'after 10 crashes Bun leaves no more than Node',
    `Node ${n.hosts2MinLater}/${n.all2MinLater}, Bun ${b.hosts2MinLater}/${b.all2MinLater}`
  )
}
/** A Mac that comes from 1.4.320, opts in, downloads the helper and starts again: does the terminal service start, and what if launchctl is slow? */
async function startfail() {
  const { spawn } = await import('node:child_process')
  const holder = join(LAB, 'hold'), seen = join(LAB, 'bootstraps.txt'), log = join(LAB, 'app-log.txt')
  say(sh(`/usr/bin/clang -O2 -o ${holder} lab/macd/hold.c 2>&1`) || 'hold built')
  let watcher
  const hold = async (ms, before = 0) => {
    watcher?.kill('SIGKILL')
    watcher = spawn(holder, [String(ms), String(before), seen], { stdio: 'ignore' })
    await delay(500)
  }
  const size = (f) => { try { return statSync(f).size } catch { return 0 } }
  let logAt = 0, seenAt = 0
  const mark = () => ((logAt = size(log)), (seenAt = size(seen)))
  const since = (f, at) => { try { return readFileSync(f).subarray(at).toString() } catch { return '' } }
  const lines = () => since(log, logAt).split('\n').filter((l) => /\[daemon\]|STARTUP FAILED|launchctl/.test(l)).map((l) => l.slice(0, 260))
  /** One app start, then a new terminal; what the user gets and what the app logged. */
  const start = async (row, name) => {
    mark()
    const t = Date.now()
    await m.open()
    const live = Object.keys(terms)
    if (live.length) await m.same(`${row.what}: start`)
    await m.term(name)
    row.terminalAfterS = Math.round((Date.now() - t) / 1000)
    await delay(2000)
    row.log = lines()
    row.failed = row.log.some((l) => /STARTUP FAILED/.test(l))
    row.bootstraps = since(seen, seenAt).trim().split('\n').map((l) => l.replace(/^\d+ /, ''))
    row.daemons = m.daemons().map((d) => `${d.runtime} ${d.launchd || 'fork'}`)
    row.marker = markers()
    row.kept = live.map((n) => alive(terms[n].pid))
    say(`START ${JSON.stringify(row)}`)
    return row
  }
  const VERSIONS = [NEW]
  /** 1.4.320 with live terminals, then `v` with its own download. */
  const arrive = async (v) => {
    m.forget()
    m.install('1.4.320')
    await m.profile()
    await m.open()
    project()
    await m.term('old1')
    await m.term('old2')
    await m.quit()
    m.policy(1000, false)
    m.install(v)
  }
  const lost = (r) => verdict(r.kept.every(Boolean), `${r.what}: no live terminal is lost`, JSON.stringify(r.kept))
  for (const v of VERSIONS) {
    // Exactly the user's path, on a slow disk.
    for (let i = 0; i < 6; i++) {
      await hold(0)
      await arrive(v)
      slow(true)
      lost(await start({ v, what: `${v} natural ${i}, update from 1.4.320 with live terminals` }, `n${i}a`))
      slow(false)
      await m.download()
      slow(true)
      await m.quit()
      lost(await start({ v, what: `${v} natural ${i}, start with the helper, live terminals` }, `n${i}b`))
      slow(false)
      await m.quit()
      // No terminals left: the old daemon is gone and this start launches Bun for the first time.
      for (const d of m.daemons()) process.kill(exact(d.pid), 'SIGTERM')
      await until(() => !m.daemons().length, 15_000)
      m.forget()
      slow(true)
      await delay(5000)
      const r = await start({ v, what: `${v} natural ${i}, first Bun start, slow disk` }, `n${i}c`)
      verdict(!r.failed, `${r.what}: the terminal service starts`, r.bootstraps.join(' '))
      slow(false)
      await m.quit()
    }
    // launchctl held past its 10 s, at once and just after it asked launchd.
    for (const runtime of ['node', 'bun']) {
      for (const before of [0, 8]) {
        const what = `${v} ${runtime}, launchctl held ${before ? 'after' : 'before'} its request`
        await m.stopEverything()
        await serveHeld(v, runtime)
        for (const d of m.daemons()) process.kill(exact(d.pid), 'SIGTERM')
        await until(() => !m.daemons().length, 15_000)
        m.forget()
        await hold(14_000, before)
        await start({ v, runtime, what: `${what}, no daemon running` }, 'h1')
        await hold(0)
        await delay(20_000)
        say(`${what}: 20 s later daemons ${JSON.stringify(m.daemons())}`)
        await m.quit()
        say(`${what}: shells after the quit ${living()}`)
        m.forget()
        const again = await start({ v, runtime, what: `${what}, next app start` }, 'h2')
        verdict(!again.failed && again.daemons.length === 1, `${what}: the next app start works`, again.daemons.join())
        await m.quit()
      }
    }
    // The update itself, with live terminals and launchctl held.
    await arrive(v)
    await hold(14_000)
    lost(await start({ v, what: `${v} update from 1.4.320, live terminals, launchctl held` }, 'u1'))
    await hold(0)
    await m.quit()
    lost(await start({ v, what: `${v} the start after that` }, 'u2'))
    await m.quit()
    await m.stopEverything()
  }
  async function serveHeld(v, runtime) {
    m.forget()
    m.install(v)
    await m.profile()
    m.policy(1000, false)
    await m.open()
    project()
    await m.term('first')
    await m.download()
    await m.quit()
    if (runtime === 'node') m.policy(1001, true)
  }
  watcher?.kill('SIGKILL')
}
/** Disk and processor load as in STARTFAIL. */
let load = []
const slow = (on) => {
  load.forEach((c) => { try { process.kill(-c.pid, 'SIGKILL') } catch {} })
  load = []
  sh(`rm -f ${LAB}/fill-*`)
  if (on) {
    const run = (c) => load.push(spawnLoad('/bin/bash', ['-c', c], { stdio: 'ignore', detached: true }))
    for (const i of [1, 2, 3]) run(`while :; do dd if=/dev/zero of=${LAB}/fill-${i} bs=1m count=1500 2>/dev/null; sync; done`)
    for (const _ of [1, 2]) run('while :; do find /Applications /System/Library /usr -type f -exec cat {} + >/dev/null 2>&1; done')
    run('while :; do sudo purge; sleep 2; done')
    for (const _ of [1, 2]) run('yes >/dev/null')
  }
}
/** Quit times at the step where all six quits of STARTFAIL were slow; QUITTIME in RULE.txt. */
async function quittime() {
  const log = join(LAB, 'app-log.txt'), root = join(UD, 'daemon-host/macos')
  const ARMS = {
    'a 1.4.326 no load': { v: NEW, load: false, optIn: true },
    'b 1.4.326 load': { v: NEW, load: true, optIn: true },
    'c 1.4.324 load': { v: OLD, load: true, optIn: true },
    'd 1.4.326 load, opt-in off': { v: NEW, load: true, optIn: false }
  }
  const names = Object.keys(ARMS), rows = []
  const staging = () => { try { return readdirSync(root).filter((n) => n.includes('staging')) } catch { return [] } }
  const tools = () => sh(`/bin/ps axww -o pid=,ppid=,args= | awk '$2==${m.appPid() || -1}' | grep -v -- --type= | cut -c1-160`).split('\n').filter(Boolean)
  for (let round = 0; round < 6; round++) {
    for (let k = 0; k < 4; k++) {
      const arm = names[(round + k) % 4], { v, load, optIn } = ARMS[arm]
      m.forget()
      m.install('1.4.320')
      await m.profile({ experimentalBunAotRuntime: optIn })
      await m.open()
      project()
      await m.term('old1')
      await m.term('old2')
      await m.quit()
      m.policy(1000, false, v === OLD)
      m.install(v)
      const openedAt = Date.now()
      slow(load)
      await m.open()
      await m.same(arm)
      await m.term('new')
      slow(false)
      if (optIn) await m.download()
      while (Date.now() - openedAt < 120_000) await delay(1000)
      slow(load)
      const pid = exact(m.appPid())
      const row = { arm, round, order: k, ageS: Math.round((Date.now() - openedAt) / 1000), helperReady: m.ready().length, stagingAtQuit: staging(), childrenAtQuit: tools(), load1: loadavg()[0] }
      let at = statSync(log).size, sampled = false
      row.log = []
      row.stagingDuringQuit = false
      const t = Date.now()
      process.kill(pid, 'SIGTERM')
      while (alive(pid) && Date.now() - t < 600_000) {
        row.stagingDuringQuit ||= staging().length > 0
        const n = statSync(log).size
        if (n > at) {
          const text = readFileSync(log).subarray(at).toString()
          at = n
          for (const l of text.split('\n').filter(Boolean)) row.log.push(`${Date.now() - t} ms ${l.slice(0, 200)}`)
        }
        if (!sampled && Date.now() - t > 40_000) {
          sampled = true
          spawnLoad('/usr/bin/sample', [String(pid), '3', '-file', join(LAB, `sample-${round}-${k}.txt`)], { stdio: 'ignore' })
        }
        await delay(50)
      }
      row.quitMs = Date.now() - t
      row.finished = !alive(pid)
      slow(false)
      row.kept = Object.values(terms).map((x) => alive(x.pid))
      row.log = row.log.slice(0, 40)
      rows.push(row)
      say(`QUIT ${JSON.stringify(row)}`)
    }
  }
  for (const arm of names) {
    const q = rows.filter((r) => r.arm === arm).map((r) => r.quitMs).sort((x, y) => x - y)
    say(`QUITS ${arm}: median ${(q[2] + q[3]) / 2} ms, all ${q.join(' ')}`)
  }
  verdict(rows.length === 24 && rows.every((r) => r.finished), 'all 24 quits finished within 10 minutes')
  verdict(rows.every((r) => r.kept.length === 3 && r.kept.every(Boolean)), 'no live terminal is lost over a quit')
  await m.stopEverything()
}
/** 1.4.326 with long live terminals, on Node or on its own Bun service, to NEW, reopened, back to 1.4.326 and to NEW again. */
async function closeAll() {
  const list = () => m.cli(['terminal', 'list', '--json']).result?.terminals ?? []
  for (const { handle } of list()) {
    m.cli(['terminal', 'close', '--terminal', handle, '--json'])
  }
  await delay(3000)
  say('terminals after closing them all:', list().length, 'shells', JSON.stringify(shellsNow()))
}
/** Login shells below any terminal service or terminal host of this machine. */
function shellsNow() {
  const all = sh('/bin/ps axww -o pid=,ppid=,args=').split('\n').map((l) => {
    const [, pid, ppid, args] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l) ?? []
    return { pid: Number(pid), ppid: Number(ppid), args }
  })
  const below = new Set([...m.daemons().map((d) => d.pid), ...sh('/usr/bin/pgrep -x orca-terminal-host').split('\n').map(Number).filter((p) => p > 1)])
  for (let grown = -1; grown !== below.size; ) {
    grown = below.size
    all.filter((x) => below.has(x.ppid)).forEach((x) => below.add(x.pid))
  }
  return all.filter((x) => below.has(x.pid) && /^-?(\S*\/)?(zsh|bash)( |$)/.test(x.args ?? '')).map(({ pid, args }) => ({ pid, args: args.slice(0, 80) }))
}
/** RULE.txt LEFTOVER. */
async function leftover() {
  const shown = { ORCA_BACKGROUND_LAUNCH: '' }
  m.serveHelper('')
  for (const [from, to, kind] of [['1.4.326', '1.4.326', 'node'], ['1.4.326', '1.4.326', 'bun'], ['1.4.324', '1.4.326', 'node'], ['1.4.327', '1.4.327', 'node'], ['1.4.327', '1.4.327', 'bun'], ['1.4.326', '1.4.327', 'bun']]) {
    const why = `${from === to ? to : `${from} to ${to}`} on ${kind}`
    m.forget()
    await m.stopEverything()
    m.install(from)
    await m.profile()
    m.policy(1000, kind === 'node', kind === 'node')
    await m.open(shown)
    project()
    await m.term('a')
    await m.term('b')
    if (from !== to) {
      await m.quit()
      m.install(to)
      await m.open(shown)
      await m.same(why)
    }
    if (kind === 'bun') {
      await until(() => m.ready().some((f) => readFileSync(f, 'utf8').startsWith(to)), 240_000, 1000)
    }
    const row = { why }
    for (const end of ['restart', 'close']) {
      const handle = terms.b?.handle
      m.forget()
      if (end === 'restart') {
        // Only a tab that is open in the window gets a new shell; takeover had switched to its tabs.
        m.cli(['terminal', 'switch', '--terminal', handle, '--json'])
        await delay(4000)
        await m.restart()
        await delay(5000)
        const now = shellsNow()
        say(`shells before the quit, ${why}:`, JSON.stringify(now))
        if (!now.length) {
          verdict(false, `${why}: the open tab has a new shell, else this part tests nothing`)
          return
        }
      } else {
        await m.open(shown)
        await delay(5000)
        await closeAll()
      }
      await m.quit()
      const t = Date.now(), first = m.daemons()
      await delay(30_000)
      row[end] = { service: first, after30s: m.daemons().map((d) => d.pid), shells: shellsNow() }
      if (end === 'restart' && row.restart.shells.length) {
        await delay(420_000 - (Date.now() - t))
        row.restart.after420s = m.daemons().map((d) => d.pid)
        // As when the user types exit: the last shell ends.
        for (const x of shellsNow()) process.kill(exact(x.pid), 'SIGHUP')
        const e = Date.now()
        row.restart.goneMsAfterLastShell = (await until(() => !m.daemons().length, 420_000, 500)) ? Date.now() - e : null
      }
    }
    say(`LEFTOVER ${JSON.stringify(row)}`)
    const { restart: a, close: b } = row
    verdict(first1(a) === kind, `${why}: the service left by "Restart terminals" runs on ${kind}`, first1(a))
    verdict(!a.after30s.length || a.shells.length > 0, `${why}: a service is left only with a live shell`, JSON.stringify(a.shells))
    verdict(!a.shells.length || a.goneMsAfterLastShell !== null, `${why}: it goes once its last shell ends`, a.goneMsAfterLastShell)
    verdict(!b.after30s.length, `${why}: with every terminal closed nothing is left 30 s after the quit`, JSON.stringify(b.after30s))
  }
}
const first1 = (x) => x.service.map((d) => d.runtime).join()
async function takeover() {
  const shown = { ORCA_BACKGROUND_LAUNCH: '' }
  const version = (pid) => /--app-version (\S+)/.exec(sh(`/bin/ps -ww -o command= -p ${pid}`))?.[1] ?? '?'
  for (const kind of ['node', 'bun']) {
    const who = `${OLD} on ${kind}`
    m.forget()
    await m.stopEverything()
    m.install(OLD)
    await m.profile()
    // From v1.4.327 on, OLD reads the same switch as NEW.
    m.policy(1000, kind === 'node' || OLD === '1.4.326', kind === 'node')
    await m.open(shown)
    project()
    if (kind === 'bun') {
      await m.term('first')
      await m.download()
      m.forget()
      await m.restart()
    }
    for (let i = 0; i < N; i++) {
      await m.term(`t${i}`)
      await m.type(`t${i}`, `clear; seq -f "T${i} row %g;" 1 8000`)
    }
    const old = await on(kind, who)
    await delay(5000)
    await lines(`${who}, before the update`, true)
    await delay(8000)
    await m.type('t0', `for i in $(seq 1 100000); do echo $i > ${file('tick')}; sleep 1; done`)
    const loop = terms.t0
    delete terms.t0
    const every = async (why) => {
      await m.same(why)
      const n = Number(got('tick'))
      await delay(4000)
      verdict(alive(loop.pid) && Number(got('tick')) > n, `${why}: a running loop goes on`, `${n} then ${got('tick')}`)
      await lines(why, true)
      const d = m.daemons()
      const row = d.map((x) => ({ ...x, version: version(x.pid) }))
      say(`SERVICE ${JSON.stringify({ why, moved: d.every((x) => x.pid !== old.pid), load1: loadavg()[0], now: row })}`)
      return row
    }
    const kept = (why, d) => verdict(d.length === 1, `${why}: exactly one terminal service`, JSON.stringify(d))
    await m.quit()
    m.policy(1001, false, kind === 'node')
    m.install(NEW)
    await m.open(shown)
    // Nothing is ready yet, so this start may keep the old service; it prepares both copies.
    kept(`${who} to ${NEW}, unprepared start`, await every(`${who} to ${NEW}, unprepared start`))
    await until(() => m.ready().some((r) => readFileSync(r, 'utf8').startsWith(NEW)), 240_000, 1000)
    verdict(m.ready().some((r) => readFileSync(r, 'utf8').startsWith(NEW)), `${NEW}: the app fetched and checked its own runtime file`)
    await delay(30_000)
    let last
    for (const n of [1, 2, 3]) {
      await delay(8000)
      await m.quit()
      await m.open(shown)
      const why = `${who} to ${NEW}, prepared start ${n}`
      kept(why, (last = await every(why)))
    }
    verdict(last[0]?.version === NEW && !alive(old.pid), `${who}: by the third prepared start ${NEW} serves the terminals and the old service is gone`, JSON.stringify(last))
    unmarked(`${who} to ${NEW}`)
    await delay(8000)
    await m.quit()
    m.policy(1002, false, kind === 'node')
    m.install(OLD)
    for (const n of [1, 2]) {
      await m.open(shown)
      const why = `back to ${OLD}, start ${n}`
      kept(why, await every(why))
      await delay(8000)
      await m.quit()
    }
    m.install(NEW)
    await m.open(shown)
    kept(`${NEW} again`, await every(`${NEW} again`))
    unmarked(`${NEW} again`)
    // Everything ends: no process may be left. "Restart terminals" gives an open tab a new shell, so every terminal is closed after it.
    const all = [...shells(), loop.pid]
    m.forget()
    await m.restart()
    await delay(5000)
    await closeAll()
    await m.quit()
    const rest = () => sh(`/bin/ps axww -o pid=,args= | grep -F -e '${m.APP}/' -e '${UD}/' | grep -v -e grep -e '/bin/sh'`)
    const t = Date.now()
    await until(() => !rest() && !all.some(alive), 420_000, 3000)
    verdict(!rest() && !all.some(alive), `${who}: no process is left after the terminals ended and the app quit`, `${Math.round((Date.now() - t) / 1000)} s ${rest().slice(0, 500)}`)
  }
}
/** A chat's agent in this service, started as the app does it, so it keeps working after the app quits. */
async function chat() {
  const dir = join(UD, 'daemon')
  const token = readFileSync(join(dir, 'daemon-v75.token'), 'utf8').trim()
  const sock = /--socket (.+?\.sock)/.exec(sh('/bin/ps axww -o args= | grep -- "--socket" | grep -v grep | grep -v relay-entry'))?.[1] ?? join(dir, 'daemon-v75.sock')
  const owner = sh(`find "${m.APP}" -name orca-provider-exec -type f | head -1`)
  const link = (role) =>
    new Promise((ok, no) => {
      const s = connect({ path: sock })
      let text = ''
      s.on('error', no)
      s.on('data', (b) => {
        text += b
        for (let i; (i = text.indexOf('\n')) >= 0; text = text.slice(i + 1)) {
          const line = JSON.parse(text.slice(0, i))
          line.type === 'hello' ? ok(s) : s.emit('answer', line)
        }
      })
      s.write(`${JSON.stringify({ type: 'hello', version: 75, token, clientId: 'lab-chat', role })}\n`)
    })
  const control = await link('control'), stream = await link('stream')
  const spec = { command: '/bin/cat', args: [], cwd: HOME, env: { PATH: '/usr/bin:/bin' }, ownerExecutable: owner }
  const answer = await new Promise((ok) => {
    control.on('answer', (x) => x.id === 'lab-1' && ok(x))
    setTimeout(() => ok({ error: 'no answer' }), 30_000)
    control.write(`${JSON.stringify({ id: 'lab-1', type: 'relaySpawn', payload: { spec, chatKey: 'lab', agent: 'lab' } })}\n`)
  })
  say('chat started:', JSON.stringify(answer).slice(0, 300))
  // Read once: a chat nobody ever read ends after a minute.
  const relayId = (answer.payload ?? answer.result)?.relayId
  const read = await new Promise((ok) => {
    control.on('answer', (x) => x.id === 'lab-2' && ok(x))
    setTimeout(() => ok({ error: 'no answer' }), 30_000)
    control.write(`${JSON.stringify({ id: 'lab-2', type: 'relayAttach', payload: { relayId, fromSeq: 0 } })}\n`)
  })
  say('chat read:', JSON.stringify(read).slice(0, 300))
  control.destroy()
  stream.destroy()
  return { sock, dir, pid: (answer.payload ?? answer.result)?.pid }
}
/** All that decides whether Orca may end a service that lost its address. */
function scene(when, pid) {
  const label = sh('/bin/launchctl list').split('\n').filter((l) => l.includes('com.stablyai.orca.terminal'))
  say(`SCENE ${when}: jobs ${JSON.stringify(label)}`)
  for (const l of label) {
    say(`SCENE job: ${sh(`/bin/launchctl print ${DOMAIN}/${l.trim().split(/\s+/)[2]}`).replace(/\s+/g, ' ').slice(0, 1500)}`)
  }
  say(`SCENE files: ${sh(`cd "${UD}/daemon" && ls -la | tail -n +2`).replace(/\n/g, ' | ').slice(0, 3000)}`)
  say(`SCENE hosts: ${sh(`cd "${UD}/daemon" && tail -n +1 pty-host-v*.pid daemon-v75.pid 2>/dev/null`).replace(/\s+/g, ' ').slice(0, 1500)}`)
  const all = sh('/bin/ps axww -o pid=,ppid=,pgid=,lstart=,args=').split('\n').map((l) => l.trim())
  const found = [String(pid)]
  for (const p of found) {
    found.push(...all.filter((l) => l.split(/\s+/)[1] === p).map((l) => l.split(/\s+/)[0]))
  }
  say(`SCENE below: ${JSON.stringify(all.filter((l) => found.includes(l.split(/\s+/)[0]) || /orca-terminal-host/.test(l)).map((l) => l.slice(0, 220)))}`)
}
/** The program's path has spaces, so the whole line is searched. */
const hostsBelow = (pid) =>
  sh('/bin/ps axww -o pid=,ppid=,args=').split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((x) => x?.[2] === String(pid) && /orca-terminal-host/.test(x[3])).map((x) => Number(x[1]))
/** RULE.txt KILLED. FIX=1: NEW carries the fix. */
async function killed() {
  m.serveHelper('')
  const fix = process.env.FIX === '1'
  for (const how of ['the app ends it', 'the app ends it, its terminal host ended first', 'it dies by itself']) {
    const byApp = how.startsWith('the app ends it')
    const why = `${NEW}${fix ? ' (fix)' : ''}, ${how}`
    m.forget()
    await m.stopEverything()
    m.install(OLD)
    await m.profile()
    m.policy(1000, false, false)
    await m.open()
    project()
    // The app fetches the Bun file only once a service has run; the restart below ends this terminal.
    await m.term('first')
    if (!(await m.download())) {
      return
    }
    m.forget()
    await m.restart()
    const old = await on('bun', `${why}: ${OLD}`)
    const record = () => sh(`ls "${UD}/daemon" | grep '^bun-daemon-run-'`)
    verdict(record() && !markers(), `${why}: the service has its run file and nothing is marked`, record())
    const c = await chat()
    await m.quit()
    verdict(alive(old.pid) && alive(c.pid), `${why}: service and chat outlive the app`, `${old.pid} ${c.pid}`)
    for (const f of [c.sock, join(c.dir, 'daemon-v75.token'), join(c.dir, 'daemon-v75.pid')]) {
      rmSync(f, { force: true })
    }
    await delay(30_000)
    verdict(alive(old.pid) && record(), `${why}: without its address it still runs and keeps its run file`, record())
    if (how.includes('host ended first')) {
      const hosts = hostsBelow(old.pid)
      verdict(hosts.length === 1, `${why}: the service has one terminal host`, JSON.stringify(hosts))
      if (!hosts.length) {
        continue
      }
      hosts.forEach((h) => process.kill(exact(h), 'SIGKILL'))
      await delay(20_000)
      const back = hostsBelow(old.pid).length
      verdict(alive(old.pid) && alive(c.pid) && record() && !back, `${why}: service, chat and run file outlive the host, and no new host comes`, `${alive(old.pid)} ${alive(c.pid)} ${back}`)
    }
    if (!byApp) {
      process.kill(exact(old.pid), 'SIGKILL')
      await until(() => !alive(old.pid), 10_000)
    }
    m.install(NEW)
    const from = statSync(join(LAB, 'app-log.txt')).size
    const log = () => readFileSync(join(LAB, 'app-log.txt')).subarray(from).toString()
    await m.open()
    await delay(5000)
    if (byApp) {
      scene('before Restart', old.pid)
      let reply = (await m.page('window.api.pty.management.restart()')).value
      say('Restart answered', JSON.stringify(reply))
      for (let n = 0; n < 3 && reply?.reason === 'confirmation-required'; n++) {
        scene(`question ${n + 1}`, old.pid)
        reply = (await m.page(`window.api.pty.management.restart(${JSON.stringify(reply.adoptedNonce)})`)).value
        say('Restart answered', JSON.stringify(reply))
      }
      await until(() => !alive(old.pid), 30_000)
      scene('after Restart', old.pid)
      verdict(!alive(old.pid) && log().includes(`pid=${old.pid} `) && /Recovered retired macOS terminal service/.test(log()), `${why}: Restart terminals ended exactly that service`, old.pid)
      say('run files after the kill:', record() || 'none')
      await m.quit()
      await m.open()
      await delay(10_000)
    }
    const told = log().includes(`The Bun terminal daemon crashed (pid ${old.pid})`)
    say(`KILLED ${JSON.stringify({ new: NEW, fix, how, told, markers: markers() })}`)
    const wanted = byApp ? !fix : true
    verdict(told === wanted && Boolean(markers()) === wanted, `${why}: counted as a crash: ${wanted ? 'yes' : 'no'}`, `${told} ${markers() || 'no marker'}`)
    await m.quit()
  }
}
/** RULE.txt KEPT. */
async function kept() {
  m.serveHelper('')
  for (const [runtime, address, press] of [['bun', 'gone', 'call'], ['node', 'gone', 'call'], ['bun', 'gone', 'button'], ['node', 'gone', 'button'], ['bun', 'there', 'call'], ['node', 'there', 'call'], ['bun', 'gone, no terminal', 'call'], ['node', 'gone, no terminal', 'call']]) {
    const why = `${runtime}, address ${address}, by ${press}`
    m.forget()
    await m.stopEverything()
    m.install(OLD)
    await m.profile()
    m.policy(1000, false, runtime === 'node')
    await m.open()
    project()
    await m.term('first')
    if (runtime === 'bun') {
      await until(() => m.ready().some((f) => readFileSync(f, 'utf8').startsWith(OLD)), 240_000, 1000)
    }
    m.forget()
    await m.restart()
    if (!address.includes('no terminal')) {
      await m.term('old')
    }
    const old = await on(runtime, `${why}: ${OLD}`)
    if (!old.pid) {
      continue
    }
    const c = await chat()
    const oldShell = terms.old?.pid ?? null
    await m.quit()
    if (address !== 'there') {
      for (const f of [c.sock, join(c.dir, 'daemon-v75.token'), join(c.dir, 'daemon-v75.pid')]) {
        rmSync(f, { force: true })
      }
    }
    m.install(NEW)
    await delay(12_000)
    await m.open()
    m.forget()
    await m.term('new')
    const newShell = terms.new?.pid ?? null
    const look = (when) => {
      scene(`${why}, ${when}`, old.pid)
      const row = { when, old: alive(old.pid), oldShell: oldShell && alive(oldShell), chat: alive(c.pid), newShell: newShell && alive(newShell), services: m.daemons() }
      say(`KEPT ${why}: ${JSON.stringify({ pids: { old: old.pid, oldShell, chat: c.pid, newShell }, ...row })}`)
      return row
    }
    const before = look('before')
    const from = statSync(join(LAB, 'app-log.txt')).size
    const said = []
    if (press === 'call') {
      let r = (await m.page('window.api.pty.management.restart()')).value
      said.push(r)
      for (let n = 0; n < 3 && r?.reason === 'confirmation-required'; n++) {
        r = (await m.page(`window.api.pty.management.restart(${JSON.stringify(r.adoptedNonce)})`)).value
        said.push(r)
      }
    } else {
      const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
      const p = browser.contexts()[0].pages().find((x) => !/devtools/.test(x.url()))
      const click = (name, scope = p) => scope.getByRole('button', { name }).first().click({ timeout: 4000 }).then(() => true, () => false)
      await click(/not now/i)
      await click(/got it/i)
      await p.keyboard.press('Meta+,')
      await delay(2000)
      await click(/^terminal$/i)
      await delay(1500)
      await p.getByText(/manage sessions/i).first().scrollIntoViewIfNeeded({ timeout: 4000 }).catch(() => {})
      said.push(`pressed ${await click(/^restart daemon$/i)}`)
      for (let n = 0; n < 4; n++) {
        await delay(1500)
        const box = p.locator('[role=dialog],[role=alertdialog]').last()
        const text = await box.innerText({ timeout: 2000 }).catch(() => '')
        if (!text || !(await click(/^restart$/i, box))) break
        said.push(text.replace(/\s+/g, ' '))
        await delay(500)
        await until(async () => !(await p.getByText('Restarting…').count()), 90_000, 100)
        said.push(`toast: ${(await p.locator('[data-sonner-toast]').allInnerTexts()).join(' / ')}`)
        await p.screenshot({ path: join(LAB, `kept-${runtime}-${n}.png`) }).catch(() => {})
      }
      await browser.close()
    }
    await delay(8000)
    const after = look('after')
    const text = readFileSync(join(LAB, 'app-log.txt')).subarray(from).toString()
    say(`KEPT ${why}: SAID ${JSON.stringify(said)}`)
    say(`KEPT ${why}: LOG ${JSON.stringify(text.split('\n').filter((l) => /daemon|terminal service|pty:management/i.test(l)).map((l) => l.slice(0, 300)))}`)
    say(`KEPT ${why}: RESULT old service ${before.old} -> ${after.old}, its shell ${before.oldShell} -> ${after.oldShell}, chat ${before.chat} -> ${after.chat}, new shell ${before.newShell} -> ${after.newShell}, services ${before.services.map((d) => d.pid)} -> ${after.services.map((d) => d.pid)}`)
    m.forget()
    await m.quit()
  }
}
/** RULE.txt NOTICE. FIX=1: NEW carries the PR. */
async function notice() {
  m.serveHelper('')
  const fix = process.env.FIX === '1'
  const OLDER = /An older terminal service keeps running/
  const between = {
    ' ends before the answer': (old) => process.kill(exact(old), 'SIGKILL'),
    ' loses its host before the answer': (old) => {
      const hosts = hostsBelow(old)
      verdict(hosts.length === 1, 'the older service has one terminal host', JSON.stringify(hosts))
      hosts.forEach((h) => process.kill(exact(h), 'SIGKILL'))
    },
    ' gains its host before the answer': () => renameSync(`${HOST_FILE}.lab`, HOST_FILE)
  }
  const HOST_FILE = join(UD, 'daemon', 'pty-host-v2.pid')
  const whats = ['older service from Bun', 'older service from Node', 'no older service']
  for (const what of [...whats, ...(fix ? Object.keys(between).map((b) => `older service from Bun${b}`) : ['older service from Bun ends before the answer'])]) {
    const why = `${NEW}${fix ? ' (fix)' : ''}, ${what}`
    const bun = what.includes('from Bun'), older = !what.startsWith('no')
    const change = Object.keys(between).find((b) => what.endsWith(b))
    m.forget()
    await m.stopEverything()
    m.install(OLD)
    await m.profile()
    m.policy(1000, false, !bun)
    await m.open()
    project()
    await m.term('first')
    if (bun) {
      await until(() => m.ready().some((f) => readFileSync(f, 'utf8').startsWith(OLD)), 240_000, 1000)
    }
    m.forget()
    await m.restart()
    await m.term('old')
    const old = await on(bun ? 'bun' : 'node', `${why}: ${OLD}`)
    if (!old.pid) {
      continue
    }
    const c = await chat()
    const oldShell = terms.old.pid
    await m.quit()
    if (older) {
      for (const f of [c.sock, join(c.dir, 'daemon-v75.token'), join(c.dir, 'daemon-v75.pid')]) {
        rmSync(f, { force: true })
      }
    } else {
      await m.stopEverything()
    }
    m.install(NEW)
    await delay(12_000)
    await m.open()
    m.forget()
    await m.term('new')
    const from = statSync(join(LAB, 'app-log.txt')).size
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
    const p = browser.contexts()[0].pages().find((x) => !/devtools/.test(x.url()))
    let n = 0
    const slug = `${fix ? 'fix' : 'base'}-${what.replace(/ /g, '-')}`
    const shot = () => p.screenshot({ path: join(LAB, `notice-${slug}-${n++}.png`), timeout: 15_000 }).catch(() => say('no picture'))
    const click = (at) => at.first().click({ timeout: 5000 }).then(() => true, () => false)
    const button = (name, scope = p) => scope.getByRole('button', { name })
    const restartButton = () => button(/^restart daemon$/i, p.locator('#terminal-manage-sessions'))
    const openRestart = async () => {
      await click(button(/not now/i))
      await click(button(/got it/i))
      if (!(await restartButton().count())) {
        // After "Not now" a second card lies over the Settings button for 10 s: close it, as a user would.
        const card = p.locator('[aria-labelledby=unified-sidebar-outro-heading]').getByRole('button', { name: 'Close', exact: true })
        const closed = (await card.count()) ? await click(card) : 'none'
        const settings = p.getByRole('button', { name: 'Settings', exact: true }).first()
        const gear = await settings.click({ timeout: 20_000 }).then(() => true, (e) => (say(`NOTICE ${why}: Settings: ${e.message.replace(/\s+/g, ' ').slice(0, 1200)}`), false))
        say(`NOTICE ${why}: card closed ${closed}`)
        await delay(2000)
        const nav = p.locator('[data-settings-sidebar]')
        const terminal = await click(button(/^terminal$/i, nav))
        await delay(2000)
        say(`NOTICE ${why}: Settings ${gear}, Terminal ${terminal}`)
        if (!(await restartButton().count())) {
          await p.getByPlaceholder('Search settings').first().fill('Manage Sessions', { timeout: 5000 }).catch(() => say('no search field'))
          await delay(1500)
          say(`NOTICE ${why}: found by search ${await click(p.getByText(/manage sessions/i))}`)
          await delay(2000)
        }
      }
      await restartButton().first().scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {})
      return click(restartButton())
    }
    /** Everything the window says from the press of the button to the last message. */
    const pressRestart = async (act) => {
      const toasts = new Set(), questions = []
      if (!(await openRestart())) {
        await shot()
        say(`NOTICE ${why}: window ${(await p.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 1500)}`)
        return null
      }
      for (let i = 0; i < 4; i++) {
        await delay(1200)
        const box = p.locator('[role=dialog]:visible,[role=alertdialog]:visible').last()
        const text = (await box.innerText({ timeout: 2000 }).catch(() => '')).replace(/\s+/g, ' ')
        if (!text) break
        questions.push(text)
        // The question about the older service is on screen; its answer comes after the change.
        if (act && (OLDER.test(text) || /existing terminal service/.test(text))) {
          act()
          act = null
          await delay(3000)
        }
        await shot()
        if (!(await click(button(/^restart$/i, box)))) break
        await until(async () => {
          for (const t of await p.locator('[data-sonner-toast]').allInnerTexts()) toasts.add(t.replace(/\s+/g, ' '))
          return !(await p.getByText('Restarting…').count())
        }, 90_000, 100)
        await delay(700)
        for (const t of await p.locator('[data-sonner-toast]').allInnerTexts()) toasts.add(t.replace(/\s+/g, ' '))
      }
      await shot()
      return { questions, toasts: [...toasts] }
    }
    if (change) {
      const tag = `${why}`
      if (change.includes('gains')) renameSync(HOST_FILE, `${HOST_FILE}.lab`)
      const was = m.daemons().map((d) => d.pid)
      const said = await pressRestart(() => between[change](old.pid))
      await delay(8000)
      const now = m.daemons().map((d) => d.pid)
      const asked = said?.questions ?? [], told = said?.toasts.join(' | ') ?? ''
      say(`NOTICE ${tag}: ${JSON.stringify({ ...said, was, now, old: old.pid, alive: alive(old.pid), shell: alive(oldShell), chat: alive(c.pid) })}`)
      verdict(asked.length === 2, `${tag}: the real button was found and the second question was answered once`, JSON.stringify(asked))
      const replaced = was.filter((x) => x !== old.pid).every((x) => !now.includes(x)) && now.some((x) => !was.includes(x))
      if (!fix) {
        say(`NOTICE ${tag}: today, connected service replaced: ${replaced}`)
      } else if (change.includes('ends')) {
        verdict(OLDER.test(asked[1] ?? '') && replaced && !alive(old.pid), `${tag}: Restart simply works`, `${was} -> ${now}`)
        verdict(/Daemon restarted\./.test(told) && !OLDER.test(told), `${tag}: the usual message, since nothing was kept`, told)
      } else {
        verdict(OLDER.test(asked[1] ?? '') === change.includes('loses'), `${tag}: the question fits what was there when it was asked`, asked[1])
        verdict(replaced && alive(old.pid) && alive(c.pid), `${tag}: the older service and its chat run on`, `${old.pid} ${c.pid}`)
        verdict(OLDER.test(told) && !/Daemon restarted\./.test(told), `${tag}: the message says it was kept`, told)
      }
      await browser.close()
      m.forget()
      await m.quit()
      continue
    }
    for (const round of ['first Restart', 'Restart again']) {
      const tag = `${why}, ${round}`
      const was = m.daemons().map((d) => d.pid)
      const said = await pressRestart()
      verdict(Boolean(said?.questions.length), `${tag}: the real button was found, pressed, and asked`, JSON.stringify(said))
      if (!said?.questions.length) break
      await delay(8000)
      const now = m.daemons().map((d) => d.pid)
      const kept = alive(old.pid) && alive(oldShell) && alive(c.pid)
      const sessions = JSON.stringify((await m.page('window.api.pty.management.listSessions()')).value)
      say(`NOTICE ${tag}: ${JSON.stringify({ ...said, was, now, old: old.pid, oldShell, chat: c.pid, kept, sessions })}`)
      const asked = said.questions.join(' | '), told = said.toasts.join(' | ')
      verdict(was.filter((x) => x !== old.pid).every((x) => !now.includes(x)) && now.some((x) => !was.includes(x)), `${tag}: the connected service is a new one`, `${was} -> ${now}`)
      if (!older) {
        verdict(!OLDER.test(asked + told) && /Daemon restarted\./.test(told), `${tag}: the usual question and message`, `${asked} ## ${told}`)
        continue
      }
      if (fix) {
        verdict(OLDER.test(asked) === kept && OLDER.test(told) === kept && /Daemon restarted\./.test(told) !== kept, `${tag}: question and message say what happened to the older service`, `kept ${kept} ## ${asked} ## ${told}`)
        verdict(!/Orca connected to an existing terminal service/.test(asked) || !kept, `${tag}: no question claims that a kept service ends`, asked)
        verdict(!new RegExp(`"pid":${oldShell}\\b`).test(sessions ?? ''), `${tag}: Orca's session list does not hold the old shell`, oldShell)
      } else {
        verdict(!OLDER.test(asked + told), `${tag}: today's window doesn't mention the older service (the fault)`, `kept ${kept} ## ${told}`)
      }
      if (round === 'first Restart') {
        verdict(kept, `${tag}: the older service, its shell and its chat run on, same PIDs`, `${old.pid} ${oldShell} ${c.pid}`)
        const text = readFileSync(join(LAB, 'app-log.txt')).subarray(from).toString()
        verdict(text.includes('Restart left older terminal services running') === fix, `${tag}: the log ${fix ? 'names' : 'does not name'} the kept case`)
      }
    }
    await browser.close()
    if (fix && older && alive(old.pid)) {
      // Unjudged: does it go once its own work ended? No text promises it.
      for (const x of [oldShell, c.pid]) if (alive(x)) process.kill(exact(x), 'SIGKILL')
      const t = Date.now()
      const gone = await until(() => !alive(old.pid), 420_000, 1000)
      say(`NOTICE ${why}: older service without work ${gone ? 'ended by itself' : 'still runs'} after ${Math.round((Date.now() - t) / 1000)} s`)
    }
    m.forget()
    await m.quit()
  }
}
/** RULE.txt BOTH. */
async function both() {
  m.serveHelper('')
  const fix = process.env.FIX === '1', why = `${NEW}, silent and kept`
  const judge = (ok, name, d) => (fix ? verdict(ok, `${why}: ${name}`, d) : say(`BOTH ${ok ? 'yes' : 'no'}: ${why}: ${name} | ${d ?? ''}`))
  const KEPT = /An older terminal service keeps running/
  m.forget()
  m.install(OLD)
  await m.profile()
  m.policy(1000, true)
  await m.open()
  project()
  await m.term('old')
  const old = await on('node', `${why}: ${OLD}`)
  const c = await chat(), oldShell = terms.old.pid
  verdict(hostsBelow(old.pid).length === 1, `${why}: the older service has one terminal host`, JSON.stringify(hostsBelow(old.pid)))
  await m.quit()
  for (const f of [c.sock, join(c.dir, 'daemon-v75.token'), join(c.dir, 'daemon-v75.pid')]) rmSync(f, { force: true })
  m.install(NEW)
  await delay(12_000)
  await m.open()
  m.forget()
  await m.term('W')
  const W = terms.W.pid, own = m.daemons().find((d) => d.pid !== old.pid)
  if (!verdict(own && alive(old.pid) && alive(oldShell) && alive(c.pid), `${why}: both services run`, JSON.stringify(m.daemons()))) return
  m.cli(['terminal', 'switch', '--terminal', terms.W.handle, '--json'])
  await delay(6000)
  await m.quit()
  process.kill(exact(own.pid), 'SIGSTOP')
  const from = readFileSync(join(LAB, 'app-log.txt')).length, t = Date.now(), s = (x = t) => Math.round((Date.now() - x) / 100) / 10
  await m.open()
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const p = browser.contexts()[0].pages().find((x) => !/devtools/.test(x.url()))
  await p.evaluate(() => {
    window.labToasts = []
    const seen = new WeakSet()
    const look = () => {
      for (const e of document.querySelectorAll('[data-sonner-toast]')) if (!seen.has(e)) { seen.add(e); window.labToasts.push(e.innerText.replace(/\s+/g, ' ')) }
    }
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true })
  })
  let n = 0
  const shot = async (what) => {
    say(`BOTH ${why}, ${s()} s, ${what}: ${await p.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 1800)).catch((e) => e.message.slice(0, 200))}`)
    await p.screenshot({ path: join(LAB, `both-${fix ? 'fix' : 'base'}-${n++}.png`), timeout: 15_000 }).catch(() => say('no picture'))
  }
  const click = (name, scope = p) => scope.getByRole('button', { name }).first().click({ timeout: 4000 }).then(() => true, () => false)
  const issue = () => p.getByText('Terminal issue').filter({ visible: true }).count()
  const state = () => JSON.stringify({ old: alive(old.pid), oldShell: alive(oldShell), chat: alive(c.pid), own: alive(own.pid), W: alive(W), services: m.daemons().map((d) => `${d.pid} ${d.launchd}`) })
  const running = () => [old.pid, oldShell, c.pid].every(alive)
  await click(/not now/i)
  await click(/got it/i)
  await p.getByText('master', { exact: true }).first().click({ timeout: 4000 }).catch(() => say('BOTH no workspace row'))
  m.cli(['terminal', 'switch', '--terminal', terms.W.handle, '--json'])
  await p.getByText('W', { exact: true }).first().click({ timeout: 4000 }).catch(() => say('BOTH no tab W'))
  judge(Boolean(await until(issue, 120_000, 250)), 'W shows its message', `${s()} s`)
  await delay(700)
  await shot('W')
  const box = await until(() => p.getByRole('button', { name: /^restart (service|daemon)$/i }).count(), 90_000, 250)
  const pressed = Date.now()
  judge(Boolean(box) && (await click(/^restart (service|daemon)$/i)), 'Restart service is offered', `${s()} s`)
  const questions = []
  for (let i = 0; i < 6; i++) {
    const dialog = p.locator('[role=dialog]:visible,[role=alertdialog]:visible').filter({ hasText: /restart/i }).last()
    if (!(await dialog.waitFor({ timeout: 10_000 }).then(() => true, () => false))) break
    await delay(700)
    const text = (await dialog.innerText().catch(() => '')).replace(/\s+/g, ' ')
    questions.push(text)
    await shot(`question ${i + 1}, ${s(pressed)} s after the button`)
    if (i === 0) judge(running() && alive(own.pid) && alive(W), 'nothing has ended while the question is open', state())
    if (/Couldn.t restart/.test(text)) break
    if (!(await click(/^restart$/i, dialog))) break
    await delay(500)
    await until(async () => !(await p.getByText('Restarting…').count()), 150_000, 100)
    say(`BOTH ${why}: answer ${i + 1}, ${s(pressed)} s after the button, ${state()}`)
    if (!alive(own.pid)) break
  }
  await delay(3000)
  await shot('settled')
  await click(/^cancel$/i)
  judge(questions.length === 1, 'exactly one question', JSON.stringify(questions))
  const serving = m.daemons().filter((d) => d.pid !== old.pid)
  judge(!alive(own.pid) && serving.length === 1, 'the frozen service is gone and one new one serves', state())
  judge(running(), 'the older service, its shell and its chat run on', state())
  const toasts = (await p.evaluate(() => window.labToasts).catch(() => [])) ?? []
  say(`BOTH ${why}: recorded only, older-service warnings: ${toasts.filter((x) => KEPT.test(x)).length}, messages: ${JSON.stringify(toasts)}`)
  const needed = Boolean(await issue())
  if (needed) {
    await click(/^retry$/i)
    await until(async () => !(await issue()), 20_000, 250)
  }
  await until(async () => !(await p.getByText('Restoring terminal').filter({ visible: true }).count()), 30_000, 250)
  await delay(1000)
  const f = file('both-W')
  rmSync(f, { force: true })
  if (!(await issue())) {
    await until(async () => {
      await p.locator('.xterm-helper-textarea:visible').last().focus({ timeout: 1000 }).catch(() => {})
      await p.keyboard.press('Control+C')
      await p.keyboard.type(`echo $$ > ${f}`)
      await p.keyboard.press('Enter')
      await delay(700)
      return Number(got('both-W')) > 0
    }, 20_000, 300)
  }
  const shell = Number(got('both-W')) || 0
  await shot('end')
  judge(shell && shell !== W && shell !== oldShell, 'W works again with a new shell', `${W} -> ${shell || 'none'}, Retry ${needed ? 'once' : 'not needed'}`)
  const log = readFileSync(join(LAB, 'app-log.txt')).subarray(from).toString()
  say(`BOTH ${why}, log: ${log.split('\n').filter((l) => /\[daemon\]|pty:management|slot|retired/i.test(l)).slice(-25).join(' / ').slice(0, 4000)}`)
  await browser.close()
  if (alive(own.pid)) process.kill(exact(own.pid), 'SIGKILL')
  m.forget()
  await m.quit()
}
/** RULE.txt V1.4.328, offline and live policy. */
async function offline() {
  const box = join(LAB, 'offline'), plain = join(box, 'plain')
  sh(`mkdir -p "${plain}"`)
  writeFileSync(join(box, 'a.tar'), zstdDecompressSync(readFileSync(join(LAB, 'dl', NEW, asset))))
  sh(`tar -xf "${box}/a.tar" -C "${plain}"`)
  const bundle = join(plain, 'Orca Agents.app'), ticket = join(bundle, 'Contents/CodeResources')
  verdict(existsSync(ticket), 'the release file carries a stapled ticket')
  rmSync(ticket, { force: true })
  m.install(NEW)
  const wanted = sh(`codesign --display -r- ${m.APP} 2>&1 | sed -n 's/^.*designated => //p'`)
  const check = (extra) => sh(`codesign --verify --deep --strict -R '=${extra ? `(${wanted}) and notarized` : wanted}' "${bundle}" 2>&1; echo "exit $?"`)
  const reach = () => sh(`curl -sS -m 8 -o /dev/null -w '%{http_code}' https://api.apple-cloudkit.com/ 2>&1`)
  say('Apple before the cut:', reach())
  sh(`sudo cp /etc/hosts "${box}/hosts"; for h in api.apple-cloudkit.com ocsp.apple.com ocsp2.apple.com crl.apple.com; do echo "127.0.0.1 $h" | sudo tee -a /etc/hosts; done; sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder`)
  say(sh(`printf 'block drop out quick proto { tcp udp } from any to 17.0.0.0/8\n' | sudo pfctl -E -f - 2>&1 | tail -3`))
  const cut = reach()
  verdict(!/^[1-5]\d\d$/.test(cut), 'Apple cannot be reached', cut)
  verdict(/exit 0/.test(check(false)), 'without its ticket the signature itself is still good', check(false))
  const control = check(true)
  verdict(!/exit 0/.test(control), 'control: without its ticket the file is refused as not notarized', control)
  m.serveHelper('')
  await m.profile()
  m.policy(1000, false)
  await m.open()
  project()
  await m.term('first')
  await m.download()
  verdict(!/^[1-5]\d\d$/.test(reach()), 'Apple was cut off until the app had accepted the file', reach())
  unmarked('offline')
  m.forget()
  await m.restart()
  await on('bun', 'offline')
  await m.term('second')
  await m.same('offline')
  await m.quit()
  sh(`sudo cp "${box}/hosts" /etc/hosts; sudo pfctl -d; sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder`)
  say('Apple after the cut:', reach())
}
/** No test policy: the app fetches the live one. */
async function livepolicy() {
  m.serveHelper('')
  m.forget()
  await m.stopEverything()
  m.install(NEW)
  await m.profile()
  await m.open()
  project()
  await m.term('first')
  await until(() => sh(`ls "${UD}"/bun-aot-staged-helpers-policy-stable.json 2>/dev/null`), 120_000)
  say('live policy:', sh(`cat "${UD}"/bun-aot-staged-helpers-policy-stable.json`))
  await m.download()
  m.forget()
  await m.restart()
  await on('bun', 'opted in, live policy')
  unmarked('live policy')
  await m.quit()
}
/** RULE.txt V1.4.328: the app's own codesign of the download is held until the app gives it up. */
async function slowcheck() {
  const log = join(LAB, 'app-log.txt')
  const checking = () => Number(sh(`ps axww -o pid=,args= | awk '$2=="/usr/bin/codesign" && $3=="--verify" && /download\\.staging-/ {print $1}' | head -1`)) || 0
  const kept = () => sh(`cd "${UD}" && find . -path '*unfinished-checks/*' -type f -exec stat -f '%z %N' {} +`)
  const start = async (v) => {
    m.forget()
    await m.stopEverything()
    m.install(v)
    await m.profile()
    m.policy(1000, false)
    await m.open()
    project()
    await m.term('first')
  }
  for (const v of [OLD, NEW]) {
    const judge = (ok, name, d) => (v === NEW ? verdict(ok, `${v}: ${name}`, d) : say(`recorded ${v}: ${name}: ${ok} | ${d}`))
    m.serveHelper('')
    await start(v)
    const from = statSync(log).size
    const text = () => readFileSync(log).subarray(from).toString()
    const held = await until(checking, 240_000, 25)
    if (!verdict(held, `${v}: the app's check of its download was caught`, held)) continue
    process.kill(exact(held), 'SIGSTOP')
    const t = Date.now()
    say('held:', sh(`ps -o pid=,stat=,args= -p ${held}`).slice(0, 400))
    await until(() => !alive(held), 200_000, 100)
    const took = Date.now() - t
    await delay(5000)
    judge(took > 100_000, 'the app waited about 120 s for it', `${took} ms`)
    judge(!markers(), 'nothing is marked', markers() || 'none')
    judge(kept().split('\n').length === 3 && Number(kept().match(/(\d+) \S+\.zst$/m)?.[1]) === statSync(join(LAB, 'dl', v, asset)).size, 'the packed file, its checksum and the count are kept', kept() || 'none')
    judge(/check 1 of 3 ran out of time/.test(text()), 'the log says check 1 of 3', text().split('\n').filter((l) => /daemon-jit/.test(l)).join(' / '))
    await on('node', `${v}, after the slow check`)
    await m.same(`${v}, after the slow check`)
    if (v !== NEW) {
      await m.quit()
      continue
    }
    const again = await until(checking, 11 * 60_000 + 30_000, 25)
    verdict(!again && !m.ready().length, `${v}: no second check in the same start (11.5 min)`, again || 'none')
    await m.quit()
    // Any download would now fail and be counted.
    mode = 'missing'
    asked = 0
    m.serveHelper(`http://127.0.0.1:${srv.address().port}/${asset}`)
    const opened = Date.now()
    await m.open()
    const second = await until(checking, 15 * 60_000, 25)
    const wait = Date.now() - opened
    verdict(second && wait > 9.5 * 60_000, `${v}: the next start checks again, 10 min later than usual`, `${second} after ${wait} ms`)
    const r = await until(() => m.ready()[0], 240_000, 1000)
    verdict(r && asked === 0, `${v}: the kept file is accepted without a download`, `${r}, ${asked} requests`)
    verdict(!kept() && !markers(), `${v}: nothing is left over and nothing is marked`, `${kept()} ${markers()}`)
    await m.same(`${v}, after the second check`)
    m.forget()
    await m.restart()
    await on('bun', `${v}, after the second check`)
    await m.quit()
    // A really bad signature, with checksums that match it.
    const tar = zstdDecompressSync(readFileSync(join(LAB, 'dl', NEW, asset)))
    tar[tar.length >> 1] ^= 0xff
    const packed = zstdCompressSync(tar), sum = (b) => createHash('sha256').update(b).digest('hex')
    altered = { packed, sums: `${sum(packed)}  ${asset}\n${sum(tar)}  ${asset.replace('.zst', '')}\n` }
    mode = 'altered'
    asked = 0
    await start(NEW)
    const marker = await until(markers, 240_000, 1000)
    verdict(marker && asked >= 2 && !kept() && !m.ready().length, `${v}: an altered file is refused at once and for good`, `${marker} ${asked} requests, kept: ${kept() || 'none'} ${sh(`cat "${UD}"/runtime/bun-aot-failures/*`)}`)
    await on('node', `${v}, after the altered file`)
    await m.quit()
  }
}
/** RULE.txt COST: what a frozen service costs the user, on Node and on Bun, same script. */
async function cost() {
  m.install(NEW)
  const plan = []
  for (const [n, order] of [['node', 'bun'], ['bun', 'node'], ['node', 'bun']].entries()) for (const r of order) plan.push([r, 'restart', n + 1])
  for (const n of [1, 2]) for (const r of ['bun', 'node']) plan.push([r, 'thaw', n])
  for (const r of ['node', 'bun']) plan.push([r, 'leave', 1])
  const extra = process.env.HANG_EXTRA
  if (extra === 'named') plan.splice(0, 99, ['node', 'none', 1], ['bun', 'none', 1], ['bun', 'restart', 1], ['node', 'restart', 1], ['node', 'leave', 1], ['bun', 'leave', 1])
  if (extra === 'who') plan.splice(0, 99, ['node', 'none', 1], ['bun', 'none', 1], ['bun', 'thaw', 1], ['node', 'thaw', 1])
  if (extra === 'reopen') plan.splice(0, 99, ...[1, 2, 3].flatMap((n) => (n % 2 ? ['node', 'bun'] : ['bun', 'node']).map((r) => [r, 'thaw', n])))
  // process.kill(pid, 0) refuses root's `login` and would call it gone.
  const here = (pid) => sh(`/bin/ps -o pid= -p ${exact(pid)}`) !== ''
  const below = (pid) => {
    const all = sh('/bin/ps axww -o pid=,ppid=').split('\n').map((l) => l.trim().split(/\s+/).map(Number))
    const found = [pid]
    for (let i = 0; i < found.length; i++) found.push(...all.filter((x) => x[1] === found[i]).map((x) => x[0]))
    return found
  }
  const sums = []
  for (const [runtime, how, round] of plan) {
    const why = `${runtime}, ${how} ${round}`
    const d = await serveOn(runtime, ['w1', 'w2'])
    m.cli(['terminal', 'switch', '--terminal', terms.w2.handle, '--json'])
    await delay(3000)
    // The last 100 rows come after Orca has quit, so only the service has them.
    await m.type('w2', 'clear; seq -f "T2 row %g;" 1 3000; sleep 25; seq -f "T2 row %g;" 3001 3100')
    await delay(9000)
    const w2 = terms.w2.pid
    await m.quit()
    await delay(25_000)
    const tree = below(d.pid), gone = {}
    const names = Object.fromEntries(tree.map((x) => [x, sh(`/bin/ps -ww -o ppid=,user=,args= -p ${x}`).replace(/\s+/g, ' ').replaceAll(UD, 'UD').replace(/UD\/daemon-host\/macos\/\S+?\/app.noindex\/Orca Agents.app\/Contents\//, '').slice(0, 330)]))
    say(`COST ${why}: processes ${JSON.stringify(names)}`)
    if (how !== 'none') process.kill(exact(d.pid), 'SIGSTOP')
    const t = Date.now(), s = (from = t) => Math.round((Date.now() - from) / 100) / 10
    await m.open()
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
    let p = browser.contexts()[0].pages().find((x) => !/devtools/.test(x.url()))
    const row = { runtime, how, round, clicks: [], processes: tree.length }
    const press = async (name, scope = p) => {
      const ok = await scope.getByRole('button', { name }).first().click({ timeout: 3000 }).then(() => true, () => false)
      if (ok) row.clicks.push(`${s()} s ${name.source.replace(/\W/g, ' ').trim()}`)
      return ok
    }
    for (const x of [/not now/i, /got it/i]) await p.getByRole('button', { name: x }).first().click({ timeout: 4000 }).catch(() => {})
    await p.getByText('master', { exact: true }).first().click({ timeout: 4000 }).catch(() => say('COST no workspace row'))
    const issue = () => p.getByText('Terminal issue').count()
    const service = () => p.getByRole('button', { name: /^restart service$/i }).count()
    const box = p.locator('[role=dialog]:visible,[role=alertdialog]:visible').last()
    const asked = () => box.getByRole('button', { name: /^restart$/i }).count()
    const busy = () => p.getByText('Restarting…').count()
    const settled = async () => until(async () => !(await p.getByText('Restoring terminal').filter({ visible: true }).count()), 30_000, 250)
    const pane = async () => {
      await settled()
      const f = file('cost')
      rmSync(f, { force: true })
      await until(async () => {
        await p.locator('.xterm-helper-textarea:visible').last().focus({ timeout: 1000 }).catch(() => {})
        await p.keyboard.press('Control+C')
        await p.keyboard.type(`echo $$ > ${f}`)
        await p.keyboard.press('Enter')
        await delay(700)
        return Number(got('cost')) > 0
      }, 20_000, 300)
      return Number(got('cost')) || 0
    }
    const rows = async () => {
      const text = await until(() => dump(p).then((x) => x.lines.map((l) => l[0]).join('\n'), () => null), 15_000)
      const seen = new Set([...(text ?? '').matchAll(/T2 row (\d+);/g)].map((x) => Number(x[1])))
      return { saved: [...seen].filter((x) => x <= 3000).length, whileClosed: [...seen].filter((x) => x > 3000).length }
    }
    row.messageAt = (await until(issue, how === 'none' ? 20_000 : 120_000, 250)) ? s() : null
    row.message = ((await p.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').match(/Terminal issue.{0,420}/) ?? [''])[0]
    await p.screenshot({ path: join(LAB, `cost-${runtime}-${how}-${round}.png`), timeout: 15_000 }).catch(() => {})
    const watch = () => tree.forEach((x) => { if (!here(x)) gone[x] ??= s(pressed) })
    let pressed = t
    if (how === 'none') {
      await delay(Math.max(0, t + 100_000 - Date.now()))
      const shell = await pane()
      row.sameShell = shell === w2
      row.rows = await rows()
      watch()
      row.ended = Object.keys(gone).length
    } else if (how === 'restart') {
      row.buttonAt = (await until(service, 90_000, 250)) ? s() : null
      await press(/^restart service$/i)
      pressed = Date.now()
      const timer = setInterval(watch, 500)
      let quiet = Date.now()
      await until(async () => {
        if (await asked()) {
          await press(/^restart$/i, box)
          quiet = Date.now()
        } else if (await busy()) quiet = Date.now()
        else if (!alive(d.pid) && !(await issue())) return true
        else if (Date.now() - quiet > 4000) {
          if (alive(d.pid)) (await service()) && (await press(/^restart service$/i))
          else await press(/^retry$/i)
          quiet = Date.now()
        }
        return false
      }, 240_000, 250)
      const shell = await pane()
      row.worksAfterPress = s(pressed)
      row.worksAfterOpen = s()
      row.sameShell = shell === w2
      row.newShell = shell > 0 && shell !== w2
      row.rows = await rows()
      await until(() => (watch(), tree.every((x) => gone[x])), 420_000, 1000)
      clearInterval(timer)
      row.left = tree.filter((x) => !gone[x]).length
      row.lastGoneAfterPress = Math.max(0, ...Object.values(gone))
    } else if (how === 'thaw') {
      await delay(Math.max(0, t + 75_000 - Date.now()))
      process.kill(exact(d.pid), 'SIGCONT')
      const thawed = Date.now()
      await until(async () => !(await issue()), 20_000, 250)
      row.byItself = !(await issue())
      if (!row.byItself) {
        await press(/^retry$/i)
        await until(async () => !(await issue()), 30_000, 250)
      }
      const shell = await pane()
      row.worksAfterRetry = shell > 0
      if (!shell) {
        // What the message says.
        await browser.close()
        await m.quit()
        watch()
        row.endedBeforeReopen = Object.keys(gone).length
        const again = Date.now()
        await m.open()
        const b2 = await chromium.connectOverCDP('http://127.0.0.1:9333')
        p = b2.contexts()[0].pages().find((x) => !/devtools/.test(x.url()))
        await p.getByText('master', { exact: true }).first().click({ timeout: 4000 }).catch(() => {})
        await delay(5000)
        const back = await pane()
        row.sameShellAfterReopen = back === w2
        row.rowsAfterReopen = await rows()
        row.issueAfterReopen = await issue()
        row.worksAfterReopen = s(again)
        await p.screenshot({ path: join(LAB, `cost-${runtime}-reopened-${round}.png`), timeout: 15_000 }).catch(() => {})
        await b2.close()
      } else {
        row.sameShell = shell === w2
        row.rows = await rows()
      }
      watch()
      row.ended = Object.keys(gone).length
    } else {
      await delay(6 * 60_000)
      watch()
      row.ended6min = Object.keys(gone).length
      await browser.close()
      await m.quit()
      await m.open()
      await delay(75_000)
      watch()
      row.endedAfterReopen = Object.keys(gone).length
      process.kill(exact(d.pid), 'SIGCONT')
      await delay(3000)
      watch()
      row.shellAlive = alive(w2)
      row.ended = Object.keys(gone).length
    }
    row.services = m.daemons().map((x) => `${x.runtime}${x.pid === d.pid ? ' (old)' : ''}`)
    row.marker = markers() || 'none'
    row.endedNames = Object.keys(gone).map((x) => names[x])
    row.stayNames = tree.filter((x) => !gone[x]).map((x) => names[x])
    say(`COST ${JSON.stringify(row)}`)
    sums.push(row)
    await browser.close().catch(() => {})
    if (alive(d.pid)) process.kill(exact(d.pid), 'SIGKILL')
    m.forget()
    await m.quit()
  }
  const of = (r, how) => sums.filter((x) => x.runtime === r && x.how === how)
  const mid = (list) => list.sort((a, b) => a - b)[list.length >> 1]
  for (const how of ['restart', 'thaw', 'leave', 'none']) {
    if (!of('node', how).length) continue
    const [n, b] = ['node', 'bun'].map((r) => of(r, how).map((x) => JSON.stringify([x.clicks.map((c) => c.replace(/^\S+ s /, '')), x.sameShell, x.newShell, x.rows, x.left, x.byItself, x.ended, x.ended6min, x.endedAfterReopen, x.shellAlive, x.sameShellAfterReopen, x.rowsAfterReopen, x.endedBeforeReopen])).sort())
    verdict(JSON.stringify([...new Set(n)]) === JSON.stringify([...new Set(b)]), `${how}: Bun costs the same clicks, shells, rows and processes as Node`, `node ${[...new Set(n)]} bun ${[...new Set(b)]}`)
  }
  if (!of('node', 'restart').length) return
  const n = mid(of('node', 'restart').map((x) => x.worksAfterPress)), b = mid(of('bun', 'restart').map((x) => x.worksAfterPress))
  verdict(b - n <= 10, 'restart: Bun is at most 10 s slower than Node', `node ${n} s, bun ${b} s`)
  verdict(of('bun', 'restart').every((x) => x.marker !== 'none') && of('node', 'restart').every((x) => x.marker === 'none'), 'restart: a hung Bun service is counted, a Node one is not')
}
/** RULE.txt BACK. */
async function back() {
  m.serveHelper('')
  m.install(NEW)
  const setting = (on) => m.page(`window.api.settings.set({ experimentalBunAotRuntime: ${on}, experimentalBunAotRuntimeOptOut: ${!on} })`)
  await serveOn('bun', ['b1'])
  await m.quit()
  const hung = await m.only()
  process.kill(exact(hung.pid), 'SIGSTOP')
  await m.open()
  m.forget()
  await m.restart()
  await m.term('n1')
  await on('node', 'after the hang')
  await marked('after the hang')
  await m.quit()
  await m.open()
  await delay(75_000)
  m.forget()
  await m.restart()
  await m.term('n2')
  const node = await on('node', 'control, setting untouched, app and service started again')
  await setting(false)
  await delay(5000)
  await setting(true)
  verdict(await until(() => !markers(), 15_000), 'off and on again lifts the block', markers() || 'none')
  verdict((await m.only()).pid === node.pid, 'the running service stays')
  await m.same('off and on again')
  await m.quit()
  await m.open()
  await m.same('app started again')
  const t = Date.now()
  await until(() => m.ready().length, 240_000, 1000)
  say(`BACK Bun file ready ${Math.round((Date.now() - t) / 1000)} s after the app start`)
  m.forget()
  await m.restart()
  await m.term('b2')
  await on('bun', 'after off and on, app started again, Restart')
  unmarked('after off and on')
  await m.same('back on Bun')
  await m.quit()
}
/** Diagnosis only, judges nothing: why does NOTICE's click on the Settings button time out? The same steps as NOTICE, on builds with and without the two PRs. */
async function gear() {
  m.serveHelper('')
  for (const what of ['new profile', 'no older service', 'older service from Node']) {
    m.forget()
    await m.stopEverything()
    m.install(what === 'new profile' ? NEW : OLD)
    await m.profile()
    m.policy(1000, true)
    await m.open()
    project()
    if (what !== 'new profile') {
      await m.term('first')
      m.forget()
      await m.restart()
      await m.term('old')
      const c = await chat()
      await m.quit()
      if (what === 'no older service') await m.stopEverything()
      else for (const f of [c.sock, join(c.dir, 'daemon-v75.token'), join(c.dir, 'daemon-v75.pid')]) rmSync(f, { force: true })
      m.install(NEW)
      await delay(12_000)
      await m.open()
      m.forget()
    }
    await m.term('new')
    const why = `GEAR ${NEW}, ${what}`
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
    const p = browser.contexts()[0].pages().find((x) => !/devtools/.test(x.url()))
    const timed = async (f) => { const t = performance.now(); await Promise.race([f(), delay(10_000)]); return Math.round(performance.now() - t) }
    const state = async () => ({
      ...(await p.evaluate(async () => {
        let frames = 0, last = performance.now(), gap = 0
        const tick = () => { frames++; requestAnimationFrame(tick) }
        requestAnimationFrame(tick)
        const beat = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now }, 20)
        await new Promise((r) => setTimeout(r, 2000))
        clearInterval(beat)
        const name = (e) => e && `${e.tagName} ${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('data-slot') ?? ''} ${String(e.className?.baseVal ?? e.className).slice(0, 100)}`
        const gears = [...document.querySelectorAll('button[aria-label="Settings"]')].map((e) => {
          const r = e.getBoundingClientRect(), top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          return { at: [r.x, r.y, r.width, r.height].map(Math.round), top: name(top), onTop: e === top || e.contains(top), hiddenBy: name(e.closest('[aria-hidden=true],[inert]')), pointerEvents: getComputedStyle(e).pointerEvents }
        })
        return { visibility: document.visibilityState, focus: document.hasFocus(), framesIn2s: frames, longestTimerGapMs: Math.round(gap), bodyPointerEvents: getComputedStyle(document.body).pointerEvents, gears, dialogs: [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(name) }
      })),
      rendererAnswersMs: [await timed(() => p.evaluate(() => 1)), await timed(() => p.evaluate(() => 1))],
      mainAnswersMs: [await timed(() => m.page('window.api.pty.management.listSessions()')), await timed(() => m.page('window.api.pty.management.listSessions()'))],
      cliMs: await timed(async () => m.cli(['worktree', 'list', '--json']))
    })
    const settings = () => p.getByRole('button', { name: 'Settings', exact: true }).first()
    const open = () => p.locator('[data-settings-sidebar]').count()
    const tryIt = async (how, f) => {
      say(`${why}, ${how}, before: ${JSON.stringify(await state())}`)
      const r = await f().then(() => 'ok', (e) => e.message.replace(/\s+/g, ' ').slice(0, 1500))
      await delay(2000)
      say(`${why}, ${how}: ${r}; Settings open ${await open()}`)
      await p.screenshot({ path: join(LAB, `gear-${what}-${how}.png`.replace(/ /g, '-')), timeout: 15_000 }).catch(() => say('no picture'))
    }
    for (const x of [/not now/i, /got it/i]) await p.getByRole('button', { name: x }).first().click({ timeout: 5000 }).catch((e) => say(`${why}, ${x}: ${e.message.replace(/\s+/g, ' ').slice(0, 700)}`))
    await tryIt('click', () => settings().click({ timeout: 5000 }))
    if (!(await open())) await tryIt('raw mouse', async () => { const b = await settings().boundingBox({ timeout: 5000 }); await p.mouse.click(b.x + b.width / 2, b.y + b.height / 2) })
    if (!(await open())) {
      await p.getByText('master', { exact: true }).first().click({ timeout: 4000 }).catch((e) => say(`${why}, workspace row: ${e.message.replace(/\s+/g, ' ').slice(0, 800)}`))
      await tryIt('click with the workspace open', () => settings().click({ timeout: 5000 }))
    }
    if (!(await open())) await tryIt('dispatched', () => settings().dispatchEvent('click', {}, { timeout: 5000 }))
    await tryIt('Terminal page', () => p.locator('[data-settings-sidebar]').getByRole('button', { name: /^terminal$/i }).first().click({ timeout: 5000 }))
    say(`${why}: Restart daemon buttons ${await p.locator('#terminal-manage-sessions').getByRole('button', { name: /^restart daemon$/i }).count()}`)
    await browser.close()
    m.forget()
    await m.quit()
  }
}
const part = process.argv[2]
say(`#### app ${part} ${NEW} on macOS ${sh('sw_vers -productVersion')} ${process.arch}`)
try {
  await { gear, look, both, panes, older, notice, kept, fresh, update, crash, frozen, reboot, downloads, freeze, updater, switchoff, hostcrash, startfail, quittime, takeover, killed, leftover, offline, livepolicy, slowcheck, cost, back }[part]()
} catch (e) {
  verdict(false, `${part} ended early`, e.stack)
}
await m.stopEverything()
sh(`cp -R "${UD}/logs" "${LAB}/logs-${part}" 2>/dev/null`)
say(`app ${part}: ${m.failures() ? `${m.failures()} FAILED` : 'all passed'}`)
process.exit(m.failures() ? 1 : 0)
