// LAB ONLY. The built crash fix on Windows; see lab/crash/rule.txt.
import * as fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import * as L from './lib.mjs'
import { marker, daemonLines } from './common.mjs'
const { say, check, need, sleep, j, alive, Orca, newProfile, until, kill, setSwitch, APP } = L
const { SETUP_A, SETUP_B, SETUP_NEW } = process.env
const dir = (o) => join(o.ud, 'daemon')
const files = (o) => fs.readdirSync(dir(o)).filter((f) => /^bun-daemon-run-.*\.json$/.test(f))
const runs = (o) => files(o).map((f) => JSON.parse(fs.readFileSync(join(dir(o), f), 'utf8')))
const put = (setup, version, args) => {
  const r = L.install(setup, args)
  need(r.exit === 0 && r.version === version, j(r))
  return r
}
const live = async (o, control, kind = 'bun', count = 3) => {
  await o.open()
  const ts = []
  for (let i = 0; i < count; i++) {
    ts.push(await o.create(i % 3 === 1 ? 'cmd.exe' : 'powershell.exe'))
  }
  const d = o.daemon()
  need(d.kind === kind, `void: daemon ${j(d)}; ${j(daemonLines(o))}`)
  if (!control && kind === 'bun') {
    const r = await until(
      'sign-in id in the run file',
      () => runs(o)[0]?.windowsLogonId && runs(o),
      15000
    )
    need(r.length === 1 && r[0].pid === d.pid, j(r))
    d.logon = r[0].windowsLogonId
  }
  need(!marker(o).length, j(marker(o)))
  return { d, ts }
}
const end = async (pid) => {
  kill(pid)
  await until('the daemon ends', () => !alive(pid), 15000, 50)
}
const other = (o, pid) =>
  until(
    'another daemon',
    () => {
      const d = o.daemon()
      return d.pid !== pid && d
    },
    60000,
    500
  )
/** Asked to stop as the app asks, so a fresh one must start. */
const endInOrder = async (o, all) => {
  const said = []
  all?.push(said)
  // Right after a start the answer can be `stale`, and the user is asked again.
  for (let i = 0; i < 5; i++) {
    let r = await o.page.evaluate(() => window.api.pty.management.restart())
    said.push(r.reason ?? 'done')
    if (r.adoptedNonce) {
      r = await o.page.evaluate((n) => window.api.pty.management.restart(n), r.adoptedNonce)
      said.push(r.reason ?? 'done')
    }
    if (r.success) {
      say('restart said', j(said))
      return r
    }
    await sleep(2000)
  }
  throw new Error(`no restart: ${j(said)}`)
}
/** The same wait through the visible buttons, with the launch delayed by 45 s. */
const restartDialog = async (o) => {
  await o.quit()
  const old = L.procs().find((x) => x.pid === o.records()[0]?.pid)?.pid
  process.env.ORCA_E2E_DAEMON_INIT_DELAY_MS = '45000'
  await o.open()
  delete process.env.ORCA_E2E_DAEMON_INIT_DELAY_MS
  const p = o.page
  p.setDefaultTimeout(10000)
  const picture = async (name) => {
    const nudge = setInterval(
      () =>
        p
          .evaluate(() => {
            const s = document.body.style
            s.opacity = s.opacity === '0.999' ? '1' : '0.999'
          })
          .catch(() => {}),
      150
    )
    try {
      const c = await p.context().newCDPSession(p)
      const { data } = await Promise.race([
        c.send('Page.captureScreenshot', { format: 'png' }),
        sleep(10000).then(() => {
          throw new Error('no picture within 10 s')
        })
      ])
      fs.mkdirSync('C:\\wd3\\out', { recursive: true })
      fs.writeFileSync(
        join('C:\\wd3\\out', `dialog-${L.appVersion()}-${o.kind}-${o.round}-${name}.png`),
        Buffer.from(data, 'base64')
      )
    } finally {
      clearInterval(nudge)
      await p.evaluate(() => (document.body.style.opacity = '')).catch(() => {})
    }
  }
  o.picture = picture
  const side = p.locator('[data-settings-sidebar]')
  const item = p.getByRole('menuitem', { name: /^Settings/ }).first()
  await until(
    'the settings page',
    async () => {
      if (!(await side.isVisible()) && !(await item.isVisible())) {
        await p
          .getByRole('button', { name: /^(Settings|Account)$/ })
          .first()
          .click()
        await sleep(500)
      }
      if (await item.isVisible()) {
        await item.click()
        await sleep(500)
      }
      return side.isVisible()
    },
    15000,
    300
  )
  await side
    .getByRole('button', { name: /^Terminal/ })
    .first()
    .click()
  const open = p.getByRole('button', { name: 'Restart daemon' }).first()
  await open.scrollIntoViewIfNeeded()
  await open.click()
  const box = p.getByRole('dialog')
  await box.getByRole('button', { name: 'Restart', exact: true }).click()
  const clicked = Date.now()
  if (o.published) {
    await box.getByText(/Couldn.t restart the terminal service/).waitFor()
    const failedAfterMs = Date.now() - clicked
    await picture('failed')
    const answer = await box.innerText()
    need(Date.now() - o.openedAt < 45000, 'void: the launch had ended')
    return {
      version: L.appVersion(),
      clickedAfterOpenMs: clicked - o.openedAt,
      failedAfterMs,
      answer
    }
  }
  const busy = box.getByRole('button', { name: 'Restarting…' })
  await busy.waitFor()
  await sleep(3000)
  await p.keyboard.press('Escape')
  await sleep(500)
  need(await busy.isDisabled(), 'the button can be pressed again')
  await picture('waiting')
  const out = {
    clickedAfterOpenMs: clicked - o.openedAt,
    stillWaitingMs: Date.now() - clicked,
    waiting: await box.innerText()
  }
  need(out.clickedAfterOpenMs < 38000 && (await busy.isVisible()), `void: ${j(out)}`)
  await busy.waitFor({ state: 'hidden', timeout: 60000 })
  out.answeredAfterOpenMs = Date.now() - o.openedAt
  need(out.answeredAfterOpenMs > 45000, `answered before the launch ended ${j(out)}`)
  await sleep(500)
  await picture('answer')
  out.answer = (await box.count()) ? await box.innerText() : 'closed'
  need(!/Couldn.t/.test(out.answer), j(out))
  if (out.answer !== 'closed') {
    // An adopted service asks again before its terminals end.
    need(/Restart the running terminal service/.test(out.answer), j(out))
    await box.getByRole('button', { name: 'Restart', exact: true }).click()
  }
  await until('the dialog closes', async () => (await box.count()) === 0, 60000)
  await other(o, old)
  await o.create()
  return out
}
const counted = async (o, old, control) => {
  const fresh = await o.create()
  const d = await other(o, old)
  if (control) {
    need(d.kind === 'bun' && !marker(o).length, `control ${j(d)} ${j(marker(o))}`)
    return { next: d.kind }
  }
  const m = marker(o)
  need(d.kind === 'node', `next daemon ${j(d)}`)
  need(
    m.length === 1 &&
      m[0][0].endsWith('windows-daemon-v4.marker') &&
      m[0][1] === 'jit_daemon_crashed',
    j(m)
  )
  await o.quit()
  await end(d.pid)
  await o.open()
  await o.create()
  const later = o.daemon()
  need(
    later.kind === 'node' && later.pid !== d.pid && !files(o).length,
    `later ${j(later)} ${files(o)}`
  )
  return { next: d.kind, later: later.kind, marker: m, prompt: fresh.promptMs }
}
const notCounted = async (o) => {
  await o.create()
  const d = o.daemon()
  const r = runs(o)
  need(d.kind === 'bun', `next daemon ${j(d)} ${j(daemonLines(o))}`)
  need(!marker(o).length, j(marker(o)))
  need(r.length === 1 && r[0].pid === d.pid, `run files ${j(r)} daemon ${d.pid}`)
  return { next: d.kind, pid: d.pid }
}
const rewrite = (o, change) => {
  const [f] = files(o)
  need(f, 'no run file after the kill')
  fs.writeFileSync(join(dir(o), f), JSON.stringify({ ...runs(o)[0], ...change }))
}
const hosts = () =>
  spawnSync('tasklist', ['/FI', 'IMAGENAME eq orca-terminal-host.exe', '/FO', 'CSV', '/NH'], {
    encoding: 'utf8'
  })
    .stdout.split('\n')
    .map((l) => +l.split('","')[1])
    .filter(Boolean)
const update = async (o, d, ts, setup = SETUP_B, version = '1.4.326') => {
  await o.quit()
  put(setup, version, ['--updated', '/S'])
  need(alive(d.pid), 'the update ended the daemon')
  o.was = d.pid
  await o.open()
  for (const t of ts) {
    await o.find(t)
  }
}
const cases = {
  async kill(o) {
    const { d } = await live(o)
    await end(d.pid)
    return counted(o, d.pid)
  },
  async closed(o) {
    const { d } = await live(o)
    await o.quit()
    need(alive(d.pid), 'it ended with the app')
    await end(d.pid)
    await o.open()
    return counted(o, d.pid)
  },
  async adopted(o) {
    const { d } = await live(o)
    await o.quit()
    await o.open()
    need(o.daemon().pid === d.pid, 'not adopted')
    await end(d.pid)
    return counted(o, d.pid)
  },
  async restart(o) {
    const { d } = await live(o)
    const r = await endInOrder(o)
    need(r.success, j(r))
    await other(o, d.pid)
    return notCounted(o)
  },
  async reopen(o) {
    const { d } = await live(o)
    await o.quit()
    await o.open()
    need(o.daemon().pid === d.pid, 'another daemon')
    return notCounted(o)
  },
  async idle(o) {
    const { d, ts } = await live(o)
    const all = (await o.rpc('terminal.list', {})).terminals
    for (const t of all) {
      await o.rpc('terminal.close', { terminal: t.handle }).catch(() => {})
    }
    await o.quit()
    const t = Date.now()
    await until('it stops by itself', () => !alive(d.pid), 300000, 1000)
    need(!files(o).length, `left ${files(o)}`)
    await o.open()
    return { idleMs: Date.now() - t, closed: ts.length, ...(await notCounted(o)) }
  },
  async switch(o) {
    const { d } = await live(o)
    setSwitch(o.ud, 'node', 1_000_001)
    await o.quit()
    await o.open()
    need((await endInOrder(o)).success, 'no restart')
    need((await other(o, d.pid)).kind === 'node', 'off has no effect')
    const off = o.daemon()
    setSwitch(o.ud, 'bun', 1_000_002)
    await o.quit()
    await o.open()
    need((await endInOrder(o)).success, 'no restart')
    await other(o, off.pid)
    return notCounted(o)
  },
  async signout(o) {
    const { d } = await live(o)
    await o.quit()
    await end(d.pid)
    need(d.logon.startsWith('S-1-5-5-'), d.logon)
    rewrite(o, { windowsLogonId: 'S-1-5-5-0-1' })
    await o.open()
    return { logon: d.logon, ...(await notCounted(o)) }
  },
  async reboot(o) {
    const { d } = await live(o)
    await o.quit()
    await end(d.pid)
    rewrite(o, { bootId: 'boot-count:1' })
    await o.open()
    return notCounted(o)
  },
  async update(o) {
    const { d, ts } = await live(o, false, 'bun', o.count ?? 3)
    const before = hosts()
    await update(o, d, ts)
    const now = o.daemon()
    need(now.version === '1.4.326' && now.pid !== d.pid, `no handover ${j(now)}`)
    const after = hosts()
    need(before.length && before.every((p) => after.includes(p)), `host ${before} / ${after}`)
    const r = await notCounted(o)
    return { ...r, version: now.version, same: now.pid === d.pid, kept: ts.length, host: after }
  },
  /** The switch case's failing restart: the daemon was just restarted, has no terminal, and the app was reopened. */
  async restartempty(o) {
    await live(o, true, o.kind)
    const said = []
    const at = []
    for (const wait of [0, 0, 20000]) {
      await o.quit()
      await o.open()
      await sleep(wait)
      const old = fs.readdirSync(dir(o)).filter((f) => f.endsWith('.pid')).length && o.daemon()
      at.push(old && { ...old, alive: alive(old.pid) })
      need((await endInOrder(o, said)).success, 'no restart')
      await sleep(1500)
    }
    await o.create()
    return { kind: o.kind, said, at }
  },
  /** A restart asked for while the start-up launch of the daemon still runs, then the same without the delay. */
  async earlyrestart(o) {
    const { d } = await live(o, true, o.kind)
    const version = L.appVersion()
    need(
      d.version === version && version === (o.published ? '1.4.324' : '1.4.325'),
      `void: ${version} ${d.version}`
    )
    const out = { version, kind: o.kind }
    for (const [name, ms] of [
      ['delayed', '12000'],
      ['control', '']
    ]) {
      await o.quit()
      process.env.ORCA_E2E_DAEMON_INIT_DELAY_MS = ms
      await o.open()
      delete process.env.ORCA_E2E_DAEMON_INIT_DELAY_MS
      if (!ms) {
        await sleep(5000)
      }
      const seen = o.log.length
      const askedAfterOpenMs = Date.now() - o.openedAt
      const first = await o.page.evaluate(() => window.api.pty.management.restart())
      out[name] = {
        first: first.reason ?? 'done',
        askedAfterOpenMs,
        afterOpenMs: Date.now() - o.openedAt,
        error: /restart failed Error: [^\n]*/.exec(o.log.slice(seen))?.[0]
      }
      await sleep(ms ? 14000 : 0)
      const said = []
      need((await endInOrder(o, said)).success, 'no restart')
      out[name].later = said[0]
      await sleep(1000)
      await o.create()
    }
    need(out.control.first !== 'failed', j(out))
    need(out.delayed.askedAfterOpenMs < 11000, `void: asked too late ${j(out)}`)
    if (o.published) {
      need(out.delayed.first === 'failed', `the release no longer shows the bug ${j(out)}`)
      return out
    }
    need(out.delayed.first !== 'failed' && out.delayed.afterOpenMs > 12000, j(out))
    return out
  },
  /** The restart dialog during the start-up launch: the release shows the error, the fix waits. */
  async dialog(o) {
    const { d } = await live(o, true, o.kind)
    const version = L.appVersion()
    need(
      d.version === version && version === (o.published ? '1.4.324' : '1.4.325'),
      `void: ${version} ${d.version}`
    )
    return restartDialog(o).catch(async (e) => {
      await o.picture?.('stopped-here').catch(() => {})
      throw e
    })
  },
  /** Is the first restart refused right after a start on the published build too? */
  async restart324(o) {
    await live(o, true, o.kind)
    const said = []
    for (let i = 0; i < 2; i++) {
      await o.quit()
      await o.open()
      const old = o.daemon().pid
      need((await endInOrder(o, said)).success, 'no restart')
      await other(o, old)
      await o.create()
    }
    return { kind: o.kind, said }
  },
  /** A crash found only after an update belongs to the old version: the new one stays on Bun. */
  async updatecrash(o) {
    const { d } = await live(o)
    await o.quit()
    await end(d.pid)
    put(SETUP_B, '1.4.326', ['--updated', '/S'])
    await o.open()
    await o.create()
    const now = o.daemon()
    const m = marker(o)
    need(now.kind === 'bun' && now.version === '1.4.326', `next daemon ${j(now)} ${j(m)}`)
    need(
      m.length === 1 &&
        m[0][0] === '1.4.325.windows-daemon-v4.marker' &&
        m[0][1] === 'jit_daemon_crashed',
      j(m)
    )
    return { next: now.kind, version: now.version, marker: m }
  },
  /** From the published 1.4.324 on Bun, whose daemon has nothing of this change. */
  async updatepublished(o) {
    const { d, ts } = await live(o, true)
    await update(o, d, ts, SETUP_A, '1.4.325')
    await o.create()
    const now = o.daemon()
    return { kind: now.kind, version: now.version, same: now.pid === d.pid }
  },
  /** Does the process that holds the shells survive the end of its daemon? */
  async hostlife(o) {
    const out = {}
    const { d } = await live(o, true, o.kind)
    const before = hosts()
    out.daemon = `${d.kind} ${d.version}`
    out.before = before
    await end(d.pid)
    await sleep(1000)
    out.after = hosts()
    out.survives = before.length > 0 && before.every((p) => out.after.includes(p))
    return out
  },
  /** The same update with the terminals on Node, to tell a fault of this change from an old one. */
  async updatenode(o) {
    const { d, ts } = await live(o, false, 'node')
    await update(o, d, ts)
    await o.create()
    const now = o.daemon()
    return { kind: now.kind, version: now.version, same: now.pid === d.pid }
  }
}
setInterval(() => {}, 1000)
const names = process.argv.slice(2)
if (names[0] === 'joborder') {
  put(SETUP_NEW, '1.4.324')
  const { jobOrder } = await import('./job-order.mjs')
  await check('job order', () => jobOrder(APP, say, need))
  process.exit(L.tally.bad ? 1 : 0)
}
const watch = await L.watcher('crash')
const PUBLISHED = [
  'control',
  'updatepublished',
  'host324bun',
  'host324node',
  'restart324bun',
  'restart324node',
  'empty324bun',
  'empty324node',
  'early324bun',
  'early324node',
  'dialog324bun',
  'dialog324node'
]
for (const name of names) {
  const control = name === 'control',
    published = PUBLISHED.includes(name)
  const run = name.startsWith('host')
    ? 'hostlife'
    : name.startsWith('empty')
      ? 'restartempty'
      : name.startsWith('dialog')
        ? 'dialog'
        : name.startsWith('early')
          ? 'earlyrestart'
          : name.replace(/^(restart324)(bun|node)$|^(update)\d+$/, '$1$3')
  const kind = name.endsWith('node') ? 'node' : 'bun'
  for (let round = 1; round <= (control ? 1 : 3); round++) {
    // A dialog round that stopped says why; more of them would only repeat it.
    if (run === 'dialog' && L.tally.bad) {
      break
    }
    if (published) {
      if (L.appVersion() !== '1.4.324' && fs.existsSync(join(APP, 'Uninstall Orca.exe'))) {
        spawnSync(join(APP, 'Uninstall Orca.exe'), ['/S', `_?=${APP}`], { timeout: 240000 })
      }
      put(SETUP_NEW, '1.4.324')
    } else if (L.appVersion() !== '1.4.325') {
      if (fs.existsSync(join(APP, 'Uninstall Orca.exe'))) {
        spawnSync(join(APP, 'Uninstall Orca.exe'), ['/S', `_?=${APP}`], { timeout: 240000 })
      }
      put(SETUP_A, '1.4.325')
    }
    const o = new Orca(newProfile(kind))
    o.kind = kind
    o.published = published
    o.round = round
    o.count = Number(/^update(\d+)$/.exec(name)?.[1] ?? 3)
    await check(`${name} ${round}`, async () => {
      if (!control) {
        return cases[run](o)
      }
      const { d } = await live(o, true)
      await end(d.pid)
      return counted(o, d.pid, true)
    })
    say('log', j(daemonLines(o), 900))
    const why = o.log.split('\n')
    why.forEach((l, i) => {
      if (/restart failed/i.test(l)) {
        say('restart error', j(why.slice(i, i + 9), 2500))
      }
    })
    if (/^(update|switch|restart|empty|early|dialog)/.test(name)) {
      const out = join('C:\\wd3\\out', `${name}-${round}`)
      fs.mkdirSync(out, { recursive: true })
      fs.writeFileSync(join(out, 'app.log'), o.log)
      fs.cpSync(join(o.ud, 'logs'), join(out, 'logs'), { recursive: true })
      fs.writeFileSync(
        join(out, 'state.json'),
        j({ was: o.was, files: fs.readdirSync(dir(o)) }, 9000)
      )
    }
    o.destroy()
    await sleep(1500)
  }
}
const shown = watch
  .events()
  .filter(
    (e) =>
      e.visible &&
      e.w > 0 &&
      e.h > 0 &&
      /orca|whoami|ConsoleWindowClass|CASCADIA/i.test(`${e.class} ${e.chain}`)
  )
await check('no visible window', () => need(!shown.length, j(shown)))
watch.end()
say('TOTAL', j(L.tally))
process.exit(L.tally.bad ? 1 : 0)
