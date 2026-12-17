import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// Reports readiness only after the launcher has closed the channel, as when it quits mid-startup.
const DAEMON_SOURCE = `
import { reportDaemonReady } from ${JSON.stringify(
  new URL('./daemon-ready-identity.ts', import.meta.url).href
)}
const events = []
const report = () => {
  reportDaemonReady({ pid: process.pid, startedAtMs: 1 }, { log: (event) => events.push(event), close() {} })
  setTimeout(() => process.stdout.write(JSON.stringify(events)), 50)
}
if (process.connected) {
  process.once('disconnect', report)
} else {
  report()
}
`

describe('reportDaemonReady', () => {
  let dir = ''

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('keeps the daemon alive when the launcher disconnected before readiness', async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-daemon-ready-'))
    await writeFile(join(dir, 'daemon.mjs'), DAEMON_SOURCE)
    const daemon = fork(join(dir, 'daemon.mjs'), [], {
      execArgv: ['--import', 'tsx'],
      stdio: ['ignore', 'pipe', 'ignore', 'ipc']
    })
    let stdout = ''
    daemon.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
    const exited = once(daemon, 'exit')
    daemon.disconnect()

    const [code] = await exited

    expect({ code, events: stdout }).toEqual({
      code: 0,
      events: JSON.stringify(['ready', 'ready-undelivered'])
    })
  })
})
