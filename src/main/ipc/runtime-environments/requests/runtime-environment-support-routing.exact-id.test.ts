// A relayed call that retries after its pairing went stale re-reads the saved server by its id. If
// that server was removed meanwhile, the retry must not land on another server named like its id.
import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'

const outcomes = vi.hoisted(() => [
  { kind: 'stale_incarnation' as const },
  { kind: 'supported' as const, runtimeId: 'rt-namesake', evidence: {} }
])
vi.mock('../connections/runtime-environment-shared-control-support', () => ({
  supportsSharedControl: async () => outcomes.shift()
}))
vi.mock('../connections/runtime-environment-capability-evidence', async (actual) => ({
  ...(await actual<object>()),
  isRuntimeEnvironmentCapabilityOutcomeCurrent: (outcome: { kind: string }) =>
    outcome.kind !== 'stale_incarnation'
}))

const { routeRuntimeEnvironmentCallBySupport } =
  await import('./runtime-environment-support-routing')

const pairingCode = (seed: number) =>
  encodePairingOffer({
    v: 2,
    endpoint: `ws://127.0.0.1:${41000 + seed}`,
    publicKeyB64: Buffer.alloc(32, seed).toString('base64'),
    deviceToken: `fake-token-${seed}`,
    pairedDeviceId: `fake-client-${seed}`
  })

describe('a relayed call retried after a stale pairing', () => {
  it('never reaches a server named like the removed one', async () => {
    const registry = mkdtempSync(join(tmpdir(), 'orca-support-routing-exact-'))
    const removed = await addEnvironmentFromPairingCode(registry, {
      name: 'Build box',
      pairingCode: pairingCode(1)
    })
    await addEnvironmentFromPairingCode(registry, { name: removed.id, pairingCode: pairingCode(2) })
    // Removed while the sync waited on the shared control support check.
    await removeEnvironment(registry, removed.id)
    const send = vi.fn(async () => ({
      id: 'sync',
      ok: true as const,
      result: {},
      _meta: { runtimeId: 'rt-namesake' }
    }))
    const call = routeRuntimeEnvironmentCallBySupport({
      userDataPath: registry,
      initialEnvironment: removed,
      method: 'pairing.delegatedMobileDevice.sync',
      timeoutMs: 1_000,
      exactId: true,
      supported: send,
      unsupported: send,
      markUsed: () => {}
    })
    await expect(call).rejects.toThrow(`Unknown environment: ${removed.id}`)
    expect(send).not.toHaveBeenCalled()
  })
})
