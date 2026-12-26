import { expect, it, vi } from 'vitest'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { SessionSearchWorkerClient } from './session-search-worker-client'

it('keeps worker load paths and credentials out of pending search errors and logs', async () => {
  const warnings: string[] = []
  const warn = vi.spyOn(console, 'warn').mockImplementation((...args) => {
    warnings.push(args.join(' '))
  })
  const client = new SessionSearchWorkerClient(undefined, () =>
    spawnWorkerThread(
      `require('node:worker_threads').parentPort.postMessage({ id: 0, trace: {} })
       throw new Error("Cannot load '/home/private-user/search.js' token=private-token")`,
      {
        name: 'orca-session-search',
        eval: true,
        execArgv: []
      }
    )
  )
  try {
    const pending = [client.request({ op: 'sync' }), client.request({ op: 'sync' })]
    await Promise.all(
      pending.map((call) => expect(call).rejects.not.toThrow(/private-user|private-token/))
    )
    expect(warnings.join(' ')).toContain('[redacted-path]')
    expect(warnings.join(' ')).not.toMatch(/private-user|private-token/)
  } finally {
    warn.mockRestore()
    client.stop()
    await client.retired()
  }
})
