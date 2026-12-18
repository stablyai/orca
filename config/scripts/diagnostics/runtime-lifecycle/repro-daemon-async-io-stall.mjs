import assert from 'node:assert/strict'
import { constants, closeSync, mkdtempSync, open, openSync, rmSync, stat } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'
import { runProcess } from '@topo/process-host'
import { spawn } from 'node-pty'

// Fault injection validates the failure boundary; the incident's workers were idle, not saturated.
if (process.platform === 'win32' || process.env.UV_THREADPOOL_SIZE !== '1') {
  throw new Error(
    'Run on macOS/Linux with TOPO_BACKGROUND_LAUNCH=1 UV_THREADPOOL_SIZE=1 node config/scripts/diagnostics/runtime-lifecycle/repro-daemon-async-io-stall.mjs'
  )
}

const dir = mkdtempSync(join(tmpdir(), 'topo-async-io-repro-'))
const fifo = join(dir, 'blocked-open')
let terminal
let healthTerminal
let blockedOpen
let released = false
function releaseWorker() {
  if (blockedOpen && !released) {
    released = true
    closeSync(openSync(fifo, constants.O_RDWR | constants.O_NONBLOCK))
  }
}
const watchdog = setTimeout(() => {
  releaseWorker()
  terminal?.kill()
  healthTerminal?.kill()
  console.error('Reproduction exceeded its deadline')
  process.exit(1)
}, 15_000)

try {
  const probeModule = join(dir, 'probe.mjs')
  await build({
    entryPoints: [resolve('src/main/daemon/health/daemon-async-io-probe.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: probeModule
  })
  const { DaemonAsyncIoProbe } = await import(pathToFileURL(probeModule).href)
  const result = await runProcess({ program: 'mkfifo', args: [fifo], timeoutMs: 3000 })
  assert.equal(result.code, 0)

  terminal = spawn('/bin/cat', [], { cwd: dir, cols: 80, rows: 24, env: process.env })
  let output = ''
  terminal.onData((chunk) => {
    output += chunk
  })
  terminal.write('BEFORE_STALL\r')
  for (let attempt = 0; !output.includes('BEFORE_STALL') && attempt < 100; attempt++) {
    await delay(10)
  }
  assert.ok(output.includes('BEFORE_STALL'), 'PTY input must work before fault injection')

  blockedOpen = new Promise((resolveOpen, rejectOpen) => {
    open(fifo, 'r', (error, fd) => {
      if (error) {
        rejectOpen(error)
      } else {
        closeSync(fd)
        resolveOpen()
      }
    })
  })
  const probe = new DaemonAsyncIoProbe()
  const pending = probe.check()
  let cwdCheckCompleted = false
  stat(dir, () => {
    cwdCheckCompleted = true
  })
  terminal.write('FIRST_TERMINAL_ONLY\r')

  // Native spawn/exit and PTY output do not require the blocked filesystem worker.
  healthTerminal = spawn('/bin/sh', ['-c', 'exit 0'], { cwd: dir, env: process.env })
  const nativeHealth = new Promise((resolveExit) => {
    healthTerminal.onExit(({ exitCode }) => resolveExit(exitCode))
  })
  assert.equal(await nativeHealth, 0)
  const health = await pending
  assert.equal(health.state, 'stalled')
  assert.equal(cwdCheckCompleted, false)
  const inputDuringStall = output.includes('FIRST_TERMINAL_ONLY')

  // Retire the owner before releasing the worker. A queued fs.write can target the next master.
  const firstMaster = terminal.fd
  const exited = new Promise((resolveExit) => terminal.onExit(resolveExit))
  terminal.kill()
  await exited
  terminal = spawn('/bin/cat', [], { cwd: dir, cols: 80, rows: 24, env: process.env })
  let replacement = ''
  terminal.onData((chunk) => {
    replacement += chunk
  })
  console.log(
    JSON.stringify({
      nativeSpawnHealthy: true,
      asyncCwdBlocked: true,
      inputDuringStall,
      masterReused: terminal.fd === firstMaster,
      detector: health
    })
  )

  releaseWorker()
  await blockedOpen
  terminal.write('REPLACEMENT_INPUT\r')
  for (
    let attempt = 0;
    (!cwdCheckCompleted || !replacement.includes('REPLACEMENT_INPUT')) && attempt < 100;
    attempt++
  ) {
    await delay(10)
  }
  assert.ok(cwdCheckCompleted)
  assert.ok(replacement.includes('REPLACEMENT_INPUT'))
  assert.ok(!replacement.includes('FIRST_TERMINAL_ONLY'), 'Input crossed into the next terminal')
  assert.ok(inputDuringStall, 'Terminal input must not wait for a filesystem worker')
  assert.equal((await probe.check()).state, 'healthy')
  console.log(JSON.stringify({ recovery: 'healthy', inputStayedWithOwner: true }))
} finally {
  releaseWorker()
  await blockedOpen
  terminal?.kill()
  healthTerminal?.kill()
  clearTimeout(watchdog)
  rmSync(dir, { recursive: true, force: true })
}
