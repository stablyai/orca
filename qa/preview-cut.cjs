// Loaded by Electron before the app. While the file QA_CUT exists, the first connection that Orca's check of a move opens to ask the host
// what it holds is cut once ({"what":"cut"}), or the distro is stopped at that moment ({"what":"stop"}). Every such connection is written down
require('./trace-wsl.cjs')
const net = require('node:net'), fs = require('node:fs'), cp = require('node:child_process'), file = process.env.QA_CUT, append = fs.appendFileSync, real = net.connect
const note = (o) => append(file + '.log', JSON.stringify({ t: Date.now(), ...o }) + '\n')
net.connect = net.createConnection = function (...a) {
  let s0 = null; const st = new Error().stack
  if (file && /prepareWslMove|previewPrepared|readHolding/.test(st)) {
    const holding = /readHolding/.test(st); let w = null; if (holding && fs.existsSync(file)) { try { w = JSON.parse(fs.readFileSync(file, 'utf8')); fs.unlinkSync(file) } catch {} }
    note({ holding, does: w?.what ?? null, s: st.split('\n').slice(2).filter((l) => !/node:internal/.test(l)).join('\n').slice(0, 2500) })
    if (w?.what === 'stop') { const r = cp.spawnSync('wsl.exe', ['--terminate', w.distro], { windowsHide: true, timeout: 30000 }); note({ stopped: r.status }) }
    s0 = real.apply(this, a); if (w?.what === 'cut') s0.once('connect', () => setTimeout(() => { note({ cut: true }); s0.destroy() }, 10)); return s0
  }
  return real.apply(this, a)
}
if (file) note({ loaded: true })
