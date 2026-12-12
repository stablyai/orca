import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { getRuntimeMetadataPath } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { RuntimeClient } from '../client'

test('an aborted local call rejects with its reason and closes its socket', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-abort-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-abort-${randomUUID()}`
    : join(profile, 'runtime.sock')
  let requested!: () => void
  const requestArrived = new Promise<void>((resolve) => {
    requested = resolve
  })
  let closed!: () => void
  const socketClosed = new Promise<void>((resolve) => {
    closed = resolve
  })
  // A runtime that takes the request and never answers it.
  const server = createServer((socket) => {
    socket.once('data', () => requested())
    socket.once('close', () => closed())
  })
  try {
    server.listen(endpoint)
    await once(server, 'listening')
    await writeFile(
      getRuntimeMetadataPath(profile),
      JSON.stringify({
        runtimeId: 'abort-test-runtime',
        pid: process.pid,
        authToken: 'fixture',
        startedAt: 1,
        transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
      }),
      { mode: 0o600 }
    )
    const stop = new AbortController()
    // Shorter than the test's own timeout, so a call that ignores the abort fails on its own.
    const pending = new RuntimeClient(profile, 20_000, null, null).call('host.load', undefined, {
      signal: stop.signal
    })
    await requestArrived
    const reason = new Error('deadline')
    stop.abort(reason)

    await expect(pending).rejects.toBe(reason)
    await socketClosed
  } finally {
    server.close()
    await rm(profile, { recursive: true, force: true })
  }
})
