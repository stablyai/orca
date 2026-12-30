// LAB ONLY. run.mjs <folder with bundles and inputs.json> <electron> <bun> <out.jsonl> <machine>
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
const [dir, electron, bun, out, machine] = process.argv.slice(2),
  exec = promisify(execFile)
const inputs = Object.keys(JSON.parse(readFileSync(join(dir, 'inputs.json'), 'utf8')))
const engines = { node: electron, bun },
  VARIANTS = ['main', 'pr', 'pause', 'free']
async function one(load, round, engine, input, variant) {
  const row = { machine: +machine, load, round, engine, input, variant }
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    LAB_PAUSE: variant === 'pause' ? '1' : ''
  }
  try {
    const bundle = join(dir, { main: 'main.mjs', free: 'free.mjs' }[variant] ?? 'pr.mjs')
    const { stdout } = await exec(engines[engine], [bundle, join(dir, 'inputs.json'), input], {
      env,
      timeout: 240_000,
      maxBuffer: 1 << 24
    })
    Object.assign(row, JSON.parse(stdout.trim().split('\n').at(-1)))
  } catch (error) {
    row.error = String(error.stderr || error).slice(0, 400)
    console.log('NO RESULT', JSON.stringify(row))
  }
  appendFileSync(out, `${JSON.stringify(row)}\n`)
}
async function rounds(load, count) {
  for (let round = 0; round < count; round++) {
    for (const [i, input] of inputs.entries()) {
      for (const engine of Object.keys(engines)) {
        for (let k = 0; k < 4; k++) {
          await one(load, round, engine, input, VARIANTS[(k + round + i + +machine) % 4])
        }
      }
    }
    console.log(new Date().toISOString(), load, 'round', round, 'done')
  }
}
await rounds('calm', 4)
const busy = Array.from({ length: cpus().length * 2 }, () =>
  spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' })
)
await rounds('loaded', 1)
for (const child of busy) {
  child.kill()
}
