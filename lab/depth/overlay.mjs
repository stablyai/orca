/* LAB: puts a freshly built out/main and out/preload over a packaged app's asar. overlay.mjs <resources dir> <built out dir> */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
const [res, out] = process.argv.slice(2),
  A = `${res}/app.asar`
const fd = fs.openSync(A, 'r'),
  h = Buffer.alloc(16)
fs.readSync(fd, h, 0, 16, 0)
const hs = h.readUInt32LE(4),
  jl = h.readUInt32LE(12),
  jb = Buffer.alloc(jl)
fs.readSync(fd, jb, 0, jl, 16)
const root = JSON.parse(jb),
  base = 8 + hs,
  bodyLen = fs.fstatSync(fd).size - base
let end = bodyLen
const add = []
const n = { packed: 0, unpacked: 0, same: 0 }
const sha = (b) => createHash('sha256').update(b).digest('hex')
for (const top of ['main', 'preload', 'renderer']) {
  for (const f of fs.readdirSync(`${out}/${top}`, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) {
      continue
    }
    const file = path.join(f.parentPath, f.name),
      rel = ['out', top, ...path.relative(`${out}/${top}`, file).split('/')]
    let d = root
    for (const p of rel.slice(0, -1)) {
      d = d.files[p] ??= { files: {} }
    }
    const old = d.files[rel.at(-1)],
      b = fs.readFileSync(file),
      hash = sha(b)
    if (old?.integrity?.hash === hash) {
      n.same++
      continue
    }
    const blocks = []
    for (let i = 0; i < b.length || !i; i += 4194304) {
      blocks.push(sha(b.subarray(i, i + 4194304)))
    }
    const e = {
      size: b.length,
      integrity: { algorithm: 'SHA256', hash, blockSize: 4194304, blocks }
    }
    if (old?.unpacked) {
      e.unpacked = true
      if (old.executable) {
        e.executable = true
      }
      fs.writeFileSync(path.join(`${res}/app.asar.unpacked`, ...rel), b)
      n.unpacked++
    } else {
      e.offset = String(end)
      end += b.length
      add.push(b)
      n.packed++
    }
    d.files[rel.at(-1)] = e
  }
}
const js = Buffer.from(JSON.stringify(root)),
  pad = (4 - (js.length % 4)) % 4,
  H = Buffer.alloc(16)
H.writeUInt32LE(4, 0)
H.writeUInt32LE(8 + js.length + pad, 4)
H.writeUInt32LE(4 + js.length + pad, 8)
H.writeUInt32LE(js.length, 12)
const body = Buffer.alloc(bodyLen)
fs.readSync(fd, body, 0, bodyLen, base)
fs.writeFileSync(`${A}.new`, Buffer.concat([H, js, Buffer.alloc(pad), body, ...add]))
fs.renameSync(`${A}.new`, A)
console.log(res, n)
