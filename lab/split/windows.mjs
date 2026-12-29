// LAB ONLY. What updates, repair and removal can do to a file that a running server holds open, or only read once.
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { join } from 'node:path'
const root = fs.mkdtempSync(join(process.env.RUNNER_TEMP, 'held-')),
  hold = `const fs=require('fs');const f=fs.openSync(process.argv[1],'r');process.stdout.write('up');process.stdin.on('data',()=>{const b=Buffer.alloc(9);fs.readSync(f,b,0,9,0);process.stdout.write(b.toString());process.exit()})`
const actions = {
  'rename a new file over it': (d, f) => {
    fs.writeFileSync(join(d, 'new'), 'BBBBBBBBB')
    fs.renameSync(join(d, 'new'), f)
  },
  'delete it': (d, f) => fs.unlinkSync(f),
  'delete it and write it again': (d, f) => {
    fs.unlinkSync(f)
    fs.writeFileSync(f, 'BBBBBBBBB')
  },
  'write over it in place': (d, f) => fs.writeFileSync(f, 'BBBBBBBBB'),
  'copy a file over it': (d, f) => {
    fs.writeFileSync(join(d, 'new'), 'BBBBBBBBB')
    fs.copyFileSync(join(d, 'new'), f)
  },
  'remove its folder': (d) => fs.rmSync(d, { recursive: true, maxRetries: 2 }),
  'rename its folder': (d) => fs.renameSync(d, `${d}-old`)
}
let n = 0
for (const [name, act] of Object.entries(actions)) {
  const d = join(root, `d${n++}`),
    f = join(d, 'late.js')
  fs.mkdirSync(d)
  fs.writeFileSync(f, 'AAAAAAAAA')
  const c = spawn(process.execPath, ['-e', hold, f], { cwd: root })
  let out = ''
  await new Promise((r) => c.stdout.on('data', (x) => ((out += x), r())))
  let result = 'ok'
  try {
    act(d, f)
  } catch (e) {
    result = e.code
  }
  c.stdin.write('x')
  await new Promise((r) => c.on('close', r))
  console.log(`${name}: ${result}; the server then reads ${out.slice(2)}`)
}
