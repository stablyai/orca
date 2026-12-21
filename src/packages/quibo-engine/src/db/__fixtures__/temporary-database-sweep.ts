import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { TEST_DSN_ENV } from '../../contracts'
import { TEST_RUN_ENV, testDatabasePrefix } from './temporary-database'

const DROP_SCRIPT = path.resolve(__dirname, '../../../scripts/drop-test-databases.cjs')
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

// Why: per-file hooks miss databases when setup throws before keeping the handle, or a hook times out or a worker dies.
export default function setup(): () => Promise<void> {
  const runId = randomBytes(6).toString('hex')
  process.env[TEST_RUN_ENV] = runId
  // Why: vitest exits 1 ms after a signal, so the teardown never runs; a detached child outlives it.
  const onSignal = (signal: NodeJS.Signals): void => {
    removeSignalHandlers()
    dropRunDatabases(runId, true)
    if (process.listenerCount(signal) === 0) {
      process.kill(process.pid, signal)
    }
  }
  const removeSignalHandlers = (): void => {
    for (const signal of SIGNALS) {
      process.off(signal, onSignal)
    }
  }
  for (const signal of SIGNALS) {
    process.once(signal, onSignal)
  }
  return async () => {
    removeSignalHandlers()
    await dropRunDatabases(runId, false)
  }
}

/** Drops only what this run created: other runs may share the server. */
function dropRunDatabases(runId: string, detached: boolean): Promise<void> {
  if (!process.env[TEST_DSN_ENV]) {
    return Promise.resolve()
  }
  const child = spawn(
    process.execPath,
    [DROP_SCRIPT, `--prefix=${testDatabasePrefix(runId)}`, '--force'],
    { detached, stdio: detached ? 'ignore' : ['ignore', 'ignore', 'inherit'], windowsHide: true }
  )
  if (detached) {
    child.unref()
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${DROP_SCRIPT} exited with ${code}`))
    )
  })
}
