import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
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
        runtime.getRuntimeId()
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
        expect(JSON.stringify(fenced)).not.toContain(runtime.getRuntimeId())
      }
      expect(await connects(direct!)).toBe(false)

      const lock = new DatabaseSync(join(userDataPath, 'orca-runtime.json.lock'))
      try {
        lock.exec('BEGIN IMMEDIATE')
        await expect(server.openCommittedAdmission()).rejects.toThrow(/locked|busy/i)
        expect(await connects(direct!)).toBe(false)
        expect(readRuntimeMetadata(userDataPath)).toBeNull()
      } finally {
        lock.close()
      }

      await server.openCommittedAdmission()
      const metadata = readRuntimeMetadata(userDataPath)
      expect(metadata?.runtimeId).toBe(runtime.getRuntimeId())
      const served = await sendRequest(local, {
        id: 'after',
        authToken: metadata!.authToken,
        method: 'status.get'
      })
      expect(served).toMatchObject({ ok: true, _meta: { runtimeId: runtime.getRuntimeId() } })
      expect(await connects(direct!)).toBe(true)
    } finally {
      await server.stop()
      await rm(userDataPath, { recursive: true, force: true })
    }
  })
})
