/* oxlint-disable eslint/curly, no-await-in-loop -- throwaway lab driver, never merged */
import { execFileSync } from 'node:child_process'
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
  for (const [file, name] of [['cut', 'the line breaks off each time'], ['flipped', 'one byte changed'], ['wrongsum', 'the checksum file is for another file'], ['other', "the other architecture's file"], ['inside', 'a byte changed inside, with a matching checksum']])
    await step(`download: ${name}`, async (n) => {
      await r.restartApp(() => { use(file); r.clearRecord() })
      await r.hostBack()
      await onNode(n, file, /keeps its Node server|not prepared|failed/)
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
    await r.restartApp(() => { use(null); r.clearRecord() })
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
/** Called by the workflow before the app runs: `node files.mjs <dir with good.tar.zst> <the other architecture's file>`. */
export function make(dir, other) {
  const flip = (from, to, part) => {
    fs.copyFileSync(from, to)
    const fd = fs.openSync(to, 'r+'), at = Math.floor(fs.statSync(to).size * part), b = Buffer.alloc(1)
    fs.readSync(fd, b, 0, 1, at)
    b[0] ^= 1
    fs.writeSync(fd, b, 0, 1, at)
    fs.closeSync(fd)
  }
  const good = `${dir}/good.tar.zst`
  const sum = (file, of = file) => fs.writeFileSync(`${dir}/${file}.tar.zst.sha256`, `${execFileSync('sha256sum', [`${dir}/${of}.tar.zst`], { encoding: 'utf8' }).slice(0, 64)}  ${file}.tar.zst\n`)
  sum('good')
  sum('cut', 'good')
  flip(good, `${dir}/flipped.tar.zst`, 0.6)
  sum('flipped', 'good')
  fs.copyFileSync(good, `${dir}/wrongsum.tar.zst`)
  sum('wrongsum', 'flipped')
  fs.copyFileSync(other, `${dir}/other.tar.zst`)
  sum('other')
  execFileSync('zstd', ['-dqf', good, '-o', `${dir}/a.tar`])
  // The program is by far the largest file of the archive, and lies in the middle of it.
  const list = execFileSync('tar', ['-tvRf', `${dir}/a.tar`], { encoding: 'utf8' }).split('\n').find((l) => l.endsWith('/orcad/orcad'))
  const block = +/block (\d+)/.exec(list)[1], size = +list.split(/\s+/)[4]
  const at = (block + 1) * 512 + Math.floor(size * 0.6)
  const fd = fs.openSync(`${dir}/a.tar`, 'r+'), b = Buffer.alloc(1)
  fs.readSync(fd, b, 0, 1, at)
  b[0] ^= 1
  fs.writeSync(fd, b, 0, 1, at)
  fs.closeSync(fd)
  execFileSync('zstd', ['-qf', '-3', '-T0', `${dir}/a.tar`, '-o', `${dir}/inside.tar.zst`])
  fs.rmSync(`${dir}/a.tar`)
  sum('inside')
  console.log(list, 'changed byte', at)
}
