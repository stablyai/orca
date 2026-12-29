/* oxlint-disable eslint/curly, no-await-in-loop -- throwaway lab driver, never merged */
import fs from 'node:fs'
import { app, downloads, extraEnv, hx, OUT, REL, UD, VERSION, slots, sleep, must, step } from './lib.mjs'
import * as ui from './ui.mjs'
import * as r from './rel.mjs'
const NAMES = ['ORCA_BUN_LINUX_SERVER_URL', 'ORCA_BUN_LINUX_SERVER_ARM64_URL']
export const use = (file) => {
  for (const k of NAMES) if (file) extraEnv[k] = `http://127.0.0.1:18080/${file}.tar.zst`
  else delete extraEnv[k]
}
const said = () => fs.readFileSync(`${OUT}/app-${app.launches}.log`, 'utf8').split('\n').filter((l) => /\[orcad\]|Bun server/i.test(l)).map((l) => l.slice(0, 300))
const copyDir = () => ['', '-arm64'].map((x) => `${UD}/bun-linux-server${x}/${VERSION}`).find((d) => fs.existsSync(d))
/** The app meets a missing, cut or damaged Bun file; the host must stay on Node and work, and a good file must then do its job. */
export default async function files(ctx) {
  await r.setUp(ctx)
  const onNode = async (n, name, pattern) => {
    const t = Date.now()
    while (Date.now() - t < 240000 && !said().some((l) => pattern.test(l))) await sleep(1000)
    n.said = said()
    n.asked = downloads.splice(0)
    // A second connect is when a switch would come.
    await ui.disconnect('h1')
    await ui.connect('h1')
    await sleep(5000)
    n.slots = slots('h1')
    n.server = r.facts().server
    n.copy = copyDir() ?? 'none'
    await r.allThere(name, n)
    must(n.server === 'node', `the server is ${n.server}`)
    must(!/ bun/.test(n.slots), `a Bun slot was installed: ${n.slots}`)
    must(n.said.some((l) => pattern.test(l)), 'the app did not say why')
  }
  await step('download: not there (404)', async (n) => {
    await onNode(n, 'gone', /keeps its Node server/)
    must(n.asked.some((u) => /gone/.test(u)), 'it never asked')
  })
  for (const [file, name, why] of [
    ['cut', 'the line breaks off each time', /download failed:(?!.*checksum)/i],
    ['flipped', 'one byte changed', /does not match its checksum/],
    ['wrongsum', 'the checksum file is for another file', /does not match its checksum/],
    ['other', "the other architecture's file", /not this version.s server/],
    ['inside', 'a byte changed inside, with a matching checksum', /./]
  ])
    await step(`download: ${name}`, async (n) => {
      await r.restartApp(() => { use(file); r.clearRecord() })
      await r.hostBack()
      await onNode(n, file, /keeps its Node server|not prepared|failed/)
      must(n.said.some((l) => why.test(l)), `another reason than meant: ${n.said}`)
      must(n.asked.some((u) => u.includes(file)), 'it never asked')
    })
  await step('a good file from the test server', async (n) => {
    await r.restartApp(() => { use('good'); r.clearRecord() })
    await r.hostBack()
    await r.slotReady(n)
    n.server = r.facts().server
  }, { fatal: true })
  await step('the copy on the desktop is damaged before the upload', async (n) => {
    must(r.facts().server === 'node', 'not on Node')
    await r.restartApp(() => {
      hx('h1', `rm -rf '${r.bunSlot()}'`)
      const f = `${copyDir()}/server.tar.zst`
      const fd = fs.openSync(f, 'r+'), at = Math.floor(fs.statSync(f).size * 0.6), b = Buffer.alloc(1)
      fs.readSync(fd, b, 0, 1, at)
      b[0] ^= 1
      fs.writeSync(fd, b, 0, 1, at)
      fs.closeSync(fd)
    })
    await r.hostBack()
    await onNode(n, 'copy', /keeps its Node server|not prepared|failed/)
  })
  await step('then the published file, from the release: Bun', async (n) => {
    await r.restartApp(() => {
      use(null)
      r.clearRecord()
      const d = copyDir()
      if (d) fs.rmSync(d, { recursive: true })
      if (r.bunSlot()) hx('h1', `rm -rf '${r.bunSlot()}'`)
      downloads.splice(0)
    })
    await r.hostBack()
    await r.slotReady(n)
    n.asked = downloads.splice(0)
    must(n.asked.length === 0, 'it came from the test server')
    await r.longAnswer('real', n)
    await ui.disconnect('h1')
    n.connectMs = await ui.connect('h1')
    await r.allThere('real', n)
    must(n.server === 'bun', `the server is ${n.server}`)
  })
}
