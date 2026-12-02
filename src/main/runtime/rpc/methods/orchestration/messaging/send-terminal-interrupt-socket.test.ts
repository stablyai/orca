import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readRuntimeMetadata } from '../../../server/runtime-metadata'
import { OrcaRuntimeRpcServer } from '../../../server/runtime-rpc'
import { openFramedSession } from '../../../server/runtime-rpc-test-harness'
import { cleanup, harness, setup } from './send-terminal-interrupt.test-fixture'

afterEach(cleanup)

it.each(['before', 'after'] as const)('handles local disconnect %s the write', async (when) => {
  const foreground = Promise.withResolvers<void>()
  const { db, inspectProcess, interrupts, mailbox, params, runtime } = await setup(
    'working',
    foreground.promise
  )
  vi.useRealTimers()
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-interrupt-'))
  const method = harness.findMethod('orchestration.send')
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    methods: [method]
  })
  try {
    await server.start()
    const metadata = readRuntimeMetadata(userDataPath)!
    const client = openFramedSession(metadata.transports[0]!.endpoint, {
      id: 'interrupt-send',
      authToken: metadata.authToken,
      method: 'orchestration.send',
      params
    })
    try {
      await vi.waitFor(() => expect(inspectProcess).toHaveBeenCalledTimes(1))
      if (when === 'after') {
        foreground.resolve()
        await vi.waitFor(() => expect(interrupts()).toEqual(['\x03']))
      }
      client.socket.destroy()
      await client.done
      await vi.waitFor(() => expect(server.readClientActivity().requestsInFlight).toBe(0))
      if (when === 'before') {
        expect(interrupts()).toEqual([])
        expect(db.getAllMessagesForHandle(mailbox)).toEqual([])
      } else {
        expect(db.getAllMessagesForHandle(mailbox)).toHaveLength(1)
      }
    } finally {
      foreground.resolve()
      client.socket.destroy()
    }
  } finally {
    await server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
