import { webcrypto } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createMemoryWebDeviceKeyStore, type WebDeviceKeyStore } from './web-device-key-store'
import { createWebRuntimeCredentialSource } from './web-runtime-credential-source'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Node's webcrypto implements the SubtleCrypto surface the key helpers call.
const subtle = webcrypto.subtle as unknown as SubtleCrypto

function sourceFor(args: {
  store: WebDeviceKeyStore
  deviceToken: string
  pairingRevision: number
}) {
  const forgetPairing = vi.fn()
  const source = createWebRuntimeCredentialSource({
    environment: {
      environmentId: 'env-1',
      hostPublicKeyB64: 'host-key',
      deviceToken: args.deviceToken,
      pairingRevision: args.pairingRevision,
      storage: 'persisted'
    },
    support: 'persistent',
    store: args.store,
    subtle,
    forgetStoredToken: vi.fn(),
    forgetPairing
  })
  return { source, forgetPairing }
}

async function migrateOnce(store: WebDeviceKeyStore, pairingRevision: number): Promise<void> {
  const { source } = sourceFor({ store, deviceToken: 'old-code', pairingRevision })
  const plan = await source.nextPlan(true)
  if (plan.kind !== 'migrate') {
    throw new Error(`expected a migration plan, got ${plan.kind}`)
  }
  await source.migrated(plan, 'keyed-1')
}

describe('browser credential plans', () => {
  it('a forgotten token with no key left drops the pairing for re-pairing', async () => {
    const { source, forgetPairing } = sourceFor({
      store: createMemoryWebDeviceKeyStore(),
      deviceToken: 'migrated:keyed-1',
      pairingRevision: 1
    })
    expect(await source.nextPlan(true)).toEqual({
      kind: 'legacy-token',
      deviceToken: 'migrated:keyed-1'
    })
    expect(forgetPairing).toHaveBeenCalledTimes(1)
  })

  it('a forgotten token whose key is still stored keeps signing in with it', async () => {
    const store = createMemoryWebDeviceKeyStore()
    await migrateOnce(store, 1)
    const { source, forgetPairing } = sourceFor({
      store,
      deviceToken: 'migrated:keyed-1',
      pairingRevision: 1
    })
    expect(await source.nextPlan(true)).toMatchObject({ kind: 'device-key', deviceId: 'keyed-1' })
    expect(forgetPairing).not.toHaveBeenCalled()
  })
})
