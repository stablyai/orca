// What the local suites need to start wrangler dev. .dev.vars is one file per checkout and overrides
// wrangler's own vars, so one left behind misconfigures the next suite, and two suites that write
// it must not run at once in one checkout.
import type { ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { constants } from 'node:os'

const DEV_VARS = new URL('../.dev.vars', import.meta.url)

// SIGHUP is a closed terminal. Node cannot pass it on to a child on Windows.
const STOP_SIGNALS: NodeJS.Signals[] =
  process.platform === 'win32' ? ['SIGINT', 'SIGTERM'] : ['SIGINT', 'SIGTERM', 'SIGHUP']

// Stays registered: a second signal must not end the suite before its exit hooks are done.
export function onStopSignal(act: (signal: NodeJS.Signals) => void): void {
  for (const signal of STOP_SIGNALS) {
    process.on(signal, () => act(signal))
  }
}

const exitOnStopSignal = (): void =>
  onStopSignal((signal) => process.exit(128 + constants.signals[signal]))

// Returns the undo: the file as it was before, or none. Also undone if the suite stops early.
export function writeDevVars(lines: string[]): () => void {
  const before = existsSync(DEV_VARS) ? readFileSync(DEV_VARS) : null
  let undone = false
  const undo = () => {
    if (undone) {
      return
    }
    undone = true
    if (before) {
      writeFileSync(DEV_VARS, before)
    } else {
      rmSync(DEV_VARS, { force: true })
    }
  }
  process.once('exit', undo)
  exitOnStopSignal()
  writeFileSync(DEV_VARS, lines.join('\n'))
  return undo
}

// Linux and macOS only, like the suites: they spawn `npx` without a shell, which Windows cannot.
// For a `detached` child: ends its whole group (npx, perhaps a shell, wrangler), now or when the suite stops early.
export function groupStop(child: ChildProcess): () => void {
  let stopped = false
  const stop = () => {
    if (stopped) {
      return
    }
    stopped = true
    try {
      process.kill(-child.pid!, 'SIGTERM')
    } catch {
      // Already gone.
    }
  }
  // Once, and no later than the leader's end: after that the group's id could become another process's.
  child.once('exit', stop)
  process.once('exit', stop)
  exitOnStopSignal()
  return stop
}

export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}
