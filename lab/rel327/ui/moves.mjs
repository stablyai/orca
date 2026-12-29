/* oxlint-disable eslint/curly, no-await-in-loop -- throwaway lab driver, never merged */
import fs from 'node:fs'
import { OUT, bunMode, hx, policy, newApp, oldApp, sleep, must, log, step, VERSION, api, app, until, slots } from './lib.mjs'
import * as ui from './ui.mjs'
import * as r from './rel.mjs'
const version = () => api('window.api.updater.getVersion()')
/** A 1.4.326 host and app with live things, through every change of app and server, each in the middle of a long answer. */
export default async function moves(ctx) {
  const { policies, want } = ctx
  const kill = { 'linux-server-v2': { killSwitch: true, rolloutPercent: 0 }, 'linux-server-arm64-v2': { killSwitch: true, rolloutPercent: 0 } }
  await r.setUp(ctx)
  // The new server's version, when it is there without waiting.
  let first = '-'
  const move = (name, label, target, f, { quiet, ...o } = {}) =>
    step(name, async (n) => {
      n.before = r.facts()
      n.active = r.active()
      if (!quiet) await r.longAnswer(label, n)
      const t = Date.now()
      await f(n)
      await r.hostBack()
      n.tookMs = Date.now() - t
      await sleep(3000)
      if (target && r.facts().server !== target) {
        // An app may put a change off while a chat is answering; the next connect after it is then the one that counts.
        n.putOff = r.facts().server
        await r.chatEnds()
        await reconnect(n)
        await r.hostBack()
        await sleep(3000)
        if (r.facts().server !== target) {
          n.chatAgentEnded = true
          r.endChatAgent()
          await sleep(3000)
          await reconnect(n)
          await r.hostBack()
        }
      }
      const s = r.facts()
      n.newServer = s.serverPid !== n.before.serverPid
      if (target && s.server !== target) n.wrongServer = s.server
      await r.allThere(label, n)
      n.app = await version()
      n.slots = slots('h1')
      must(!n.wrongServer, `the server is ${n.wrongServer}, wanted ${target}`)
    }, o)
  const reconnect = async (n) => {
    const { serverPid } = r.facts()
    await ui.disconnect('h1')
    // Node has nothing to switch to, so a plain server restart is its comparison.
    if (!bunMode) hx('h1', `kill -TERM ${serverPid}`)
    n.connectMs = await ui.connect('h1')
  }
  const ready = (name) =>
    step(name, async (n) => {
      // Bun is only prepared right after a connect, and the buttons updated the host without one.
      await ui.disconnect('h1')
      n.connectMs = await ui.connect('h1')
      if (bunMode) await r.slotReady(n)
      n.server = r.facts().server
      must(n.server === 'node', `the server is ${n.server}`)
    }, { fatal: true })
  await move('app 1.4.326 to 1.4.327', 'update', 'node', async (n) => {
    n.old = await version()
    first = '-'
    const was = r.active()
    must(n.old === '1.4.326', `the old app is ${n.old}`)
    await r.restartApp(() => { newApp(); policy(policies, 9100) })
    must((await version()) === VERSION, 'not the new app')
    await r.hostBack()
    await sleep(5000)
    if (r.active() !== was) first = r.active()
  }, { fatal: true })
  // With open terminals Orca does not update a host by itself. A user presses Update on the host's row, then Update anyway.
  await move('the update of the server, by its own buttons, with everything open', 'updated', 'node', async (n) => {
    if (n.active === first) return void (n.alreadyDone = true)
    n.pressed = []
    await ui.hostsPage()
    await sleep(3000)
    n.card = (await ui.card('h1').innerText()).replace(/\s+/g, ' ')
    const t = Date.now()
    while (Date.now() - t < 120000 && r.active() === n.active) {
      const dialog = await app.page.locator('[role=dialog]:visible, [role=alertdialog]:visible').count()
      for (const name of [/^Update anyway/, /^Update server$/, ...(dialog ? [] : [/^Update( Orca on this host)?$/])]) {
        const b = app.page.getByRole('button', { name }).locator('visible=true').first()
        if ((await b.isVisible().catch(() => false)) && (await b.isEnabled().catch(() => false))) {
          n.said = (await (dialog ? app.page.locator('[role=dialog]:visible, [role=alertdialog]:visible').last() : ui.card('h1')).innerText()).replace(/\s+/g, ' ').slice(0, 600)
          if (await b.click({ timeout: 3000 }).then(() => true, () => false)) n.pressed.push([Date.now() - t, String(name)])
          break
        }
      }
      await sleep(3000)
    }
    n.dialogAfter = (await app.page.locator('[role=dialog]:visible, [role=alertdialog]:visible').allInnerTexts()).join(' | ').replace(/\s+/g, ' ').slice(0, 600)
    n.now = r.active()
    if (n.now === n.active) fs.writeFileSync(`${OUT}/no-update.txt`, await app.page.locator('body').ariaSnapshot())
    await ui.clear()
    must(n.now !== n.active, `still ${n.now}; pressed ${JSON.stringify(n.pressed)}`)
  }, { quiet: true, fatal: true })
  await ready('Bun prepared beside Node')
  await move('to the new server', 'to-new', want, reconnect)
  await step('memory with four things open', r.memory)
  await step('a plain reconnect', async (n) => {
    const { serverPid } = r.facts()
    await ui.disconnect('h1')
    n.connectMs = await ui.connect('h1')
    must(r.facts().serverPid === serverPid, 'another server')
  })
  await step('port forwarding over a reconnect', async (n) => {
    hx('h1', 'mkdir -p ~/site && echo "<title>Lab page</title><h1>Hello from h1</h1>" > ~/site/index.html; cd ~/site; setsid python3 -m http.server 8123 --bind 127.0.0.1 >/dev/null 2>&1 < /dev/null &')
    await sleep(1500)
    await r.portForward(n)
  })
  await move('switch turned off for everyone: back to Node', 'killed', 'node', async (n) => {
    await r.restartApp(() => policy(bunMode ? kill : {}, 9200))
    await r.hostBack()
    await sleep(5000)
    n.byRestartOfTheApp = r.facts().server
    if (n.byRestartOfTheApp !== 'node') await reconnect(n)
  })
  if (bunMode) {
    await step('switch on again: this host waits for the next release', async (n) => {
      n.record = r.record()
      await r.restartApp(() => policy(policies, 9300))
      await r.hostBack()
      await sleep(45000)
      await ui.disconnect('h1')
      await ui.connect('h1')
      n.server = r.facts().server
      log('stays on', n.server)
    })
    await step('prepare the next change', async (n) => {
      r.clearRecord()
      await ui.disconnect('h1')
      await ui.connect('h1')
      await r.slotReady(n)
    }, { fatal: true })
    await move('Node to Bun a second time', 'to-new-again', want, reconnect)
  }
  await move('back to the 1.4.326 app', 'old-app', null, async () => {
    await r.restartApp(() => { oldApp() })
    must((await version()) === '1.4.326', 'not the old app')
  })
  await move('reconnect with the 1.4.326 app', 'old-app-again', null, async (n) => {
    await ui.disconnect('h1')
    n.connectMs = await ui.connect('h1')
  })
  await move('to 1.4.327 again', 'new-app', null, async (n) => {
    await r.restartApp(() => { newApp(); policy(policies, 9400) })
    n.app = await version()
  })
  if (bunMode) {
    await step('on Bun again', async (n) => {
      if (r.facts().server !== 'bun') {
        n.was = 'node'
        r.clearRecord()
        await ui.disconnect('h1')
        await ui.connect('h1')
        await r.slotReady(n)
        await ui.disconnect('h1')
        await ui.connect('h1')
      }
      must(r.facts().server === 'bun', 'not on Bun')
    })
    await move("the person's own switch off: back to Node", 'own-switch', 'node', async (n) => {
      await ui.openSettings(/Experimental/)
      const sw = app.page.getByRole('switch', { name: 'Toggle Bun AOT runtime' })
      await sw.evaluate((e) => e.scrollIntoView({ block: 'center' }))
      await sleep(500)
      await sw.click()
      await until('saved', async () => (await api('window.api.settings.get()')).experimentalBunAotRuntimeOptOut === true)
      await ui.clear()
      await reconnect(n)
    })
  }
}
