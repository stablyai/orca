import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildServePairingReadiness } from './serve-pairing-readiness'
import { isWorkerRole, setWorkerRole } from '../runtime/orchestration/worker-join/worker-role'
import { WORKER_JOIN_STATE_FILE } from '../runtime/orchestration/worker-join/worker-join-state'

describe('serve pairing readiness on a joined worker', () => {
  afterEach(() => setWorkerRole(false))

  it('mints no pairing offer when a restart finds the worker joined, before its tunnel is up', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'orca-joined-'))
    try {
      await writeFile(
        join(userData, WORKER_JOIN_STATE_FILE),
        JSON.stringify({
          v: 1,
          coordinator: { addresses: ['203.0.113.5'], port: 6768, publicKeyB64: 'a2V5' },
          environmentId: 'env-1',
          credential: 'cred',
          joinedAt: '2026-12-02T00:00:00.000Z'
        })
      )
      const createPairingOffer = vi.fn()
      const readiness = await buildServePairingReadiness(
        {},
        {
          getWebSocketEndpoint: () => null,
          createPairingOffer,
          getDeviceRegistry: () => null,
          getE2EEPublicKey: () => null
        },
        userData
      )
      expect(createPairingOffer).not.toHaveBeenCalled()
      expect(readiness.pairing).toMatchObject({ available: false, reason: 'role_worker' })
      expect(isWorkerRole()).toBe(true)
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })
})
