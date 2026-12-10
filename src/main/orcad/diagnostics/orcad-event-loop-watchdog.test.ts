import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { ORCAD_EVENT_LOOP_WATCHDOG_WORKER_SOURCE } from './orcad-event-loop-watchdog'

// The worker writes straight to fd 2 because a blocked main thread cannot log for it.
const HOST = `
const { Worker } = require('node:worker_threads')
const worker = new Worker(process.env.WATCHDOG_SOURCE, {
  eval: true,
  workerData: { beat: new SharedArrayBuffer(4), checkIntervalMs: 20, warnAfterMs: 50, exitAfterMs: null }
})
worker.on('message', (message) => { if (message.type === 'stalled') process.exit(0) })
`

describe('orcad event loop watchdog', () => {
  it('timestamps the stall line like every other orcad.log line', async () => {
    const child = spawn(process.execPath, ['-e', HOST], {
      env: { ...process.env, WATCHDOG_SOURCE: ORCAD_EVENT_LOOP_WATCHDOG_WORKER_SOURCE },
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk
    })
    const exitCode = await new Promise<number | null>((resolve) => child.on('exit', resolve))
    expect(exitCode).toBe(0)
    expect(stderr).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[orcad\] event loop blocked for \d+s; requests are not being answered\n$/
    )
  }, 20_000)
})
