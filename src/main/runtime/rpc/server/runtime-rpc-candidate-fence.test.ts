import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { isTerminalsEndedClose } from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { OrcaRuntimeService } from '../../orca-runtime'
import { STATUS_METHODS } from '../methods/host-management/status'
import { readRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { createRuntimeTransportMetadata } from './runtime-rpc-socket-metadata'
import { sendRequest } from './runtime-rpc-test-harness'

function connects(endpoint: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new WebSocket(endpoint)
    socket.once('open', () => {
      socket.close()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

class IdleStopServer extends OrcaRuntimeRpcServer {
  holdRequest(): () => void {
    const held = Promise.withResolvers<void>()
    void this.parts.admission.trackRequest(() => held.promise)
    return held.resolve
  }
}

describe('update candidate admission fence', () => {
  it('names no runtime and accepts no client until the cutover commits', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-candidate-fence-'))
    const runtime = new OrcaRuntimeService()
    const server = new OrcaRuntimeRpcServer({
      runtime,
      methods: STATUS_METHODS,
      userDataPath,
      enableWebSocket: true,
      wsPort: 0,
      fenceUntilCommitted: true
    })
    await server.start()
    try {
      const local = createRuntimeTransportMetadata(
        userDataPath,
        process.pid,
        process.platform,
        runtime.parts.host.getRuntimeId()
      ).endpoint
      const direct = server.getWebSocketEndpoint()
      // Bound, so the supervisor can judge a real endpoint, yet undiscoverable.
      expect(direct).toMatch(/^ws:\/\//u)
      expect(readRuntimeMetadata(userDataPath)).toBeNull()
      // Nothing was published, so there is nothing to reclaim or to report reclaimed.
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await server.checkRuntimeMetadataOwnership()
      expect(warned).not.toHaveBeenCalled()
      expect(readRuntimeMetadata(userDataPath)).toBeNull()
      warned.mockRestore()
      // An unauthenticated probe gets the same answer: even a rejection would carry the runtime id.
      for (const authToken of ['wrong', undefined]) {
        const fenced = await sendRequest(local, { id: 'probe', authToken, method: 'status.get' })
        expect(fenced).toMatchObject({
          id: 'probe',
          ok: false,
          error: { code: 'runtime_unavailable' },
          _meta: { runtimeId: '' }
        })
        expect(JSON.stringify(fenced)).not.toContain(runtime.parts.host.getRuntimeId())
      }
      expect(await connects(direct!)).toBe(false)

      server.openCommittedAdmission()
      const metadata = readRuntimeMetadata(userDataPath)
      expect(metadata?.runtimeId).toBe(runtime.parts.host.getRuntimeId())
      const served = await sendRequest(local, {
        id: 'after',
        authToken: metadata!.authToken,
        method: 'status.get'
      })
      expect(served).toMatchObject({
        ok: true,
        _meta: { runtimeId: runtime.parts.host.getRuntimeId() }
      })
      expect(await connects(direct!)).toBe(true)
    } finally {
      await server.stop()
    }
  })
})

// Desktops up to v1.4.308 redial after anything but 4410; newer ones read the reason too.
describe('idle stop close', () => {
  it.each([
    { terminalsGone: true, busy: false, code: 4410, reason: 'orcad stopped idle, terminals ended' },
    { terminalsGone: false, busy: false, code: 4410, reason: 'orcad stopped idle' },
    { terminalsGone: true, busy: true, code: 1012, reason: 'orcad stopping' }
  ])('sends $code "$reason"', async ({ terminalsGone, busy, code, reason }) => {
    const server = new IdleStopServer({
      runtime: new OrcaRuntimeService(),
      methods: STATUS_METHODS,
      userDataPath: mkdtempSync(join(tmpdir(), 'orca-idle-stop-close-')),
      enableWebSocket: true,
      wsPort: 0
    })
    await server.start()
    try {
      const socket = new WebSocket(server.getWebSocketEndpoint()!)
      await once(socket, 'open')
      const release = busy ? server.holdRequest() : null
      const closed = once(socket, 'close')
      server.fenceForIdleStop(terminalsGone)
      socket.send('{}')
      const [closeCode, closeReason] = await closed
      release?.()
      expect([closeCode, String(closeReason)]).toEqual([code, reason])
      expect(isTerminalsEndedClose(closeCode, String(closeReason))).toBe(terminalsGone && !busy)
    } finally {
      await server.stop()
    }
  })
})
