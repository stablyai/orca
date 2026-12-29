/* oxlint-disable eslint/curly, no-await-in-loop -- throwaway lab driver, never merged */
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { api, app, hx, hostState, hostUp, sshWorks, slots, policy, OUT, sleep, must, until, step } from './lib.mjs'
import * as ui from './ui.mjs'
import * as r from './rel.mjs'
const small = (mb) => ['--tmpfs', `/home/tester/.orca-remote:exec,size=${mb}m,mode=700,uid=1000,gid=1000`]
const LIST = {
  hmusl: ['hmusl', []],
  hglibc: ['hglibc', []],
  hrocky: ['hrocky', []],
  hsmall: ['uihost', small(1500)],
  hfill: ['uihost', small(4000)]
}
const said = (h) => fs.readFileSync(`${OUT}/app-${app.launches}.log`, 'utf8').split('\n').filter((l) => /\[orcad\]/.test(l) && (!h || l.includes(h))).map((l) => l.slice(0, 260))
const look = (h) => {
  const s = hostState(h)
  return { server: s.server, serverMb: s.serverMb, daemon: s.daemon, servers: s.servers.length, daemons: s.daemons.length }
}
const works = async (h) => {
  await ui.openWorkspace(`w-${h}`)
  await sleep(1500)
  await ui.newTerminal()
  const shell = await ui.run(h, `uname -m > /tmp/arch`)
  must(/^\d+:/.test(shell), shell)
  return shell
}
const free = (h) => hx(h, "df -Pm ~/.orca-remote 2>/dev/null | awk 'NR==2{print $4}'", { ok: false })
/** Hosts that no Bun server is made for, or without room for it: first as today, then with the switch on. */
export default async function hosts({ policies }) {
  const today = {}
  for (const [h, [image, extra]] of Object.entries(LIST))
    await step(`${h} today: connect and work`, async (n) => {
      hostUp(h, image, extra)
      await until('ssh', () => sshWorks(h), 60000)
      hx(h, `mkdir -p ~/w-${h} && echo x > ~/w-${h}/a.txt`)
      n.libc = hx(h, 'ldd --version 2>&1 | head -1', { ok: false })
      await ui.addHost(h)
      try {
        n.connectMs = await ui.connect(h, 200000)
        n.connected = true
      } catch (e) {
        n.card = (await ui.card(h).innerText()).replace(/\s+/g, ' ').slice(0, 500)
        n.refused = e.message.slice(0, 200)
        await ui.clear()
      }
      if (n.connected) {
        await ui.addProject(h, `/home/tester/w-${h}`, 'folder')
        await works(h)
      }
      Object.assign(n, look(h))
      n.freeMb = free(h)
      today[h] = { server: n.server, connected: Boolean(n.connected) }
    })
  await step('the switch is turned on', async (n) => {
    // Fills the disk as soon as an upload has begun, before the host can unpack it.
    if (today.hfill?.connected) {
      const script = `cd /home/tester/.orca-remote; was=$(df -Pm . | awk 'NR==2{print $4}'); echo "ready $was" > /tmp/fill.log; while :; do now=$(df -Pm . | awk 'NR==2{print $4}'); if [ $((was - now)) -ge 15 ]; then echo "began at $now" >> /tmp/fill.log; ls -la >> /tmp/fill.log; dd if=/dev/zero of=.lab-filler bs=1M 2>> /tmp/fill.log; echo full >> /tmp/fill.log; break; fi; sleep 0.02; done`
      spawnSync('docker', ['exec', '-d', '-u', 'root', 'hfill', 'bash', '-c', script])
    }
    await r.restartApp(() => policy(policies, 9100))
    await sleep(90000)
    n.said = said()
  })
  for (const h of Object.keys(LIST))
    await step(`${h} with the switch on: as today`, async (n) => {
      must(today[h], 'not looked at before')
      const t = Date.now()
      const reason = { hsmall: /hsmall keeps its Node server: low_disk/, hfill: /hfill keeps its Node server/ }[h]
      while (reason && Date.now() - t < 240000 && !said(h).some((l) => reason.test(l))) await sleep(1000)
      if (h === 'hrocky') await until('the Bun slot', () => / bun/.test(slots(h)), 240000, 1000).catch(() => {})
      await sleep(8000)
      if (today[h].connected) {
        await works(h)
        n.slotsBefore = slots(h)
        await ui.disconnect(h)
        n.connectMs = await ui.connect(h, 300000)
        await sleep(3000)
        await works(h)
      } else {
        n.connect = await ui.connect(h, 120000).then(() => 'connected', (e) => e.message.slice(0, 200))
        await ui.clear()
        must(n.connect !== 'connected', 'it was refused before')
      }
      n.said = said(h)
      Object.assign(n, look(h))
      n.slots = slots(h)
      n.freeMb = free(h)
      if (h === 'hfill') {
        n.fill = hx(h, 'cat /tmp/fill.log', { ok: false })
        n.left = hx(h, 'ls -la ~/.orca-remote; du -sm ~/.orca-remote/* ~/.orca-remote/.[a-z]* 2>/dev/null', { ok: false })
        must(/full/.test(n.fill), 'the disk was never filled')
      }
      if (reason) must(n.said.some((l) => reason.test(l)), 'the app did not say why')
      // glibc 2.28 is supported, so there the Bun server must run.
      must(n.server === (h === 'hrocky' ? 'bun' : today[h].server), `the server is ${n.server}`)
      if (h !== 'hrocky') must(!/ bun/.test(n.slots), 'a Bun slot was installed')
      if (today[h].connected) must(n.servers === 1 && n.daemons === 1, `${n.servers} servers, ${n.daemons} daemons`)
    })
  await step('hfill has room again: Bun after the next start of the app', async (n) => {
    must(today.hfill?.connected, 'no such host')
    hx('hfill', 'rm -f /home/tester/.orca-remote/.lab-filler', { user: 'root' })
    n.freeMb = free('hfill')
    await r.restartApp()
    await until('the Bun slot', () => / bun/.test(slots('hfill')), 300000, 1000)
    await sleep(8000)
    await ui.disconnect('hfill')
    await ui.connect('hfill')
    await works('hfill')
    Object.assign(n, look('hfill'))
    must(n.server === 'bun', `the server is ${n.server}`)
  })
  await step('reported only: what a click on the switch stores for someone new', async (n) => {
    const stored = async () => {
      const s = await api('window.api.settings.get()')
      return { optIn: s.experimentalBunAotRuntime, optOut: s.experimentalBunAotRuntimeOptOut }
    }
    await api('window.api.settings.set(arg)', { experimentalBunAotRuntime: false, experimentalBunAotRuntimeOptOut: false })
    await ui.openSettings(/Experimental/)
    const sw = app.page.getByRole('switch', { name: 'Toggle Bun AOT runtime' })
    await sw.evaluate((e) => e.scrollIntoView({ block: 'center' }))
    n.status = await api('window.api.app.bunAotRuntime.getStatus()')
    n.looks = [await sw.getAttribute('aria-checked')]
    n.stored = [await stored()]
    for (let i = 0; i < 2; i++) {
      await sw.click()
      await sleep(3000)
      n.stored.push(await stored())
      const later = app.page.getByRole('button', { name: /^(Restart later|Close|Done)$/ }).first()
      if (await later.isVisible().catch(() => false)) await later.click()
      await sleep(1000)
      n.looks.push(await sw.getAttribute('aria-checked'))
    }
    await ui.clear()
  })
}
