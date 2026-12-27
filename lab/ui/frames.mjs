/** Compares three views of the same flood: xterm's own rows, the layer the user sees, and presented pixels. */
import fs from 'node:fs'
import { OUT, log, must, sleep, until } from './lib.mjs'
const SAMPLER = () => {
  const root = [...document.querySelectorAll('.terminal-pane-root .xterm')].findLast((x) =>
    x.checkVisibility()
  )
  const s = (globalThis.__frames = { on: false, list: [], held: 0 })
  const blank = (e) => !e?.innerText.trim()
  const tick = () => {
    if (s.on) {
      const screen = root.querySelector('.xterm-screen')
      const copy = root.querySelector('[data-terminal-replay-frame]')
      const hidden = getComputedStyle(screen).opacity === '0'
      const rows = screen.querySelector('.xterm-rows')
      const dom = Boolean(rows?.childElementCount)
      if (hidden) {
        s.held++
      }
      const layer = dom && blank(rows)
      const copyRows = copy?.querySelector('.xterm-rows')
      const shown = hidden ? !copy || (dom && blank(copyRows)) : layer
      if (layer || shown || hidden) {
        s.list.push([
          Date.now(),
          Number(layer),
          Number(shown),
          Number(hidden),
          Number(Boolean(copy))
        ])
      }
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  const b = root.querySelector('.xterm-screen').getBoundingClientRect()
  return {
    box: [b.left, b.top, b.width, b.height],
    canvases: root.querySelectorAll('.xterm-screen canvas').length,
    rows: root.querySelectorAll('.xterm-rows > *').length
  }
}
export async function floodFrames(page, n, ui, finished) {
  const c = await page.context().newCDPSession(page)
  const dir = `${OUT}/frames`
  fs.mkdirSync(dir)
  n.webgl = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    return gl ? gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : 'none'
  })
  await sleep(5000)
  Object.assign(n, await page.evaluate(SAMPLER))
  must(process.env.FRAMES === 'off' ? n.rows > 5 : n.canvases > 0 && n.rows === 0, 'wrong renderer')
  const index = []
  let keep = false
  c.on('Page.screencastFrame', (f) => {
    void c.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {})
    if (keep) {
      const name = `${String(index.length).padStart(6, '0')}.jpg`
      fs.writeFileSync(`${dir}/${name}`, Buffer.from(f.data, 'base64'))
      index.push([name, f.metadata.timestamp * 1000, f.metadata.deviceWidth, f.metadata.offsetTop])
    }
  })
  await c.send('Page.startScreencast', { format: 'jpeg', quality: 60, everyNthFrame: 1 })
  n.control = []
  n.layer = 0
  n.shown = 0
  n.held = 0
  const all = []
  for (let i = 0; i < 30; i++) {
    const id = `v${i}x${Date.now().toString(36)}`
    await ui.type(`seq 1 1000000; echo x > /tmp/${id}`)
    // From the first numbers on: the typed command alone is a nearly empty screen.
    await sleep(250)
    keep = true
    await page.evaluate(() => Object.assign(globalThis.__frames, { on: true, list: [], held: 0 }))
    await until('the flood', () => finished(id), 30000, 200)
    await sleep(2500)
    keep = false
    const s = await page.evaluate(() => Object.assign(globalThis.__frames, { on: false }))
    n.layer += s.list.filter((x) => x[1]).length
    n.shown += s.list.filter((x) => x[2]).length
    n.held += s.held
    all.push(...s.list)
    if (i === 9 || i === 19) {
      keep = true
      const from = Date.now()
      await page.evaluate(async () => {
        const e = [...document.querySelectorAll('.terminal-pane-root .xterm')]
          .findLast((x) => x.checkVisibility())
          .querySelector('.xterm-screen')
        e.style.opacity = '0'
        await new Promise((r) => setTimeout(r, 300))
        e.style.removeProperty('opacity')
      })
      n.control.push([from, Date.now()])
      await sleep(300)
      keep = false
    }
  }
  await c.send('Page.stopScreencast')
  n.presented = index.length
  fs.writeFileSync(`${OUT}/samples.json`, JSON.stringify(all))
  fs.writeFileSync(`${OUT}/index.json`, JSON.stringify({ index, box: n.box, control: n.control }))
  log('frames', n.presented)
  must(n.presented > 300, 'too few presented frames')
}
