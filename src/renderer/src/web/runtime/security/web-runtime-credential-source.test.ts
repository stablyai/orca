import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createMemoryWebDeviceKeyStore,
  webDeviceKeyId,
  type WebDeviceKeyStore
} from './web-device-key-store'
import {
  createWebRuntimeCredentialSource,
  withWebRuntimeAuthPlan,
  type WebRuntimeCredentialSource
} from './web-runtime-credential-source'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Node's webcrypto implements the SubtleCrypto surface the key helpers call.
const subtle = webcrypto.subtle as unknown as SubtleCrypto

function sourceFor(args: {
  store: WebDeviceKeyStore
  deviceToken: string
  pairingRevision: number
  keyInMemory?: boolean
}) {
  return createWebRuntimeCredentialSource({
    environment: {
      environmentId: 'env-1',
      hostPublicKeyB64: 'host-key',
      deviceToken: args.deviceToken,
      pairingRevision: args.pairingRevision,
      storage: args.keyInMemory ? 'session' : 'persisted'
    },
    support: args.keyInMemory ? 'session-no-ed25519' : 'persistent',
    store: args.store,
    subtle,
    forgetStoredToken: vi.fn(),
    onDeviceRevoked: vi.fn()
  })
}

async function migrateOnce(store: WebDeviceKeyStore, pairingRevision: number): Promise<void> {
  await migrate(sourceFor({ store, deviceToken: 'old-code', pairingRevision }))
}

async function migrate(source: WebRuntimeCredentialSource): Promise<void> {
  const plan = await source.nextPlan(true)
  if (plan.kind !== 'migrate') {
    throw new Error(`expected a migration plan, got ${plan.kind}`)
  }
  await source.migrated(plan, 'keyed-1')
}

async function openWith(source: WebRuntimeCredentialSource): Promise<string> {
  return new Promise((resolve) =>
    withWebRuntimeAuthPlan(
      source,
      true,
      (plan) => resolve(plan.kind),
      () => resolve('retry-later'),
      (error) => resolve(error.reason)
    )
  )
}

describe('a browser that keeps its sign-in key in memory', () => {
  it('cannot sign back in with its pairing code after the server revokes it', async () => {
    const source = sourceFor({
      store: createMemoryWebDeviceKeyStore(),
      deviceToken: 'code',
      pairingRevision: 1,
      keyInMemory: true
    })
    await migrate(source)
    expect(await openWith(source)).toBe('device-key')
    await source.deviceRevoked('keyed-1')
    expect(await openWith(source)).toBe('device-revoked')
  })
})

describe('a migrated pairing whose code is already forgotten', () => {
  const pairing = { deviceToken: 'migrated:keyed-1', pairingRevision: 1 }

  beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}))
  afterEach(() => vi.restoreAllMocks())

  it('is refused without opening a socket once its key is gone', async () => {
    const store = createMemoryWebDeviceKeyStore()
    expect(await openWith(sourceFor({ store, ...pairing }))).toBe('device-revoked')
  })

  it('keeps signing in while its key is stored', async () => {
    const store = createMemoryWebDeviceKeyStore()
    await migrateOnce(store, 1)
    expect(await openWith(sourceFor({ store, ...pairing }))).toBe('device-key')
  })

  it("keeps another tab's replacement when revocation overlaps re-pairing", async () => {
    const store = createMemoryWebDeviceKeyStore()
    await migrateOnce(store, 1)
    const key = await store.get(webDeviceKeyId('host-key', 'env-1'))
    if (!key) {
      throw new Error('Expected a registered device')
    }
    const source = sourceFor({ store, ...pairing })
    const revocation = source.deviceRevoked('keyed-1')
    await store.put({ ...key, deviceId: 'keyed-2', pairingRevision: 2 })
    await revocation
    expect((await store.get(key.id))?.deviceId).toBe('keyed-2')
  })

  it('retries when the key store cannot be read, since the key may still exist', async () => {
    const store = {
      ...createMemoryWebDeviceKeyStore(),
      get: () => Promise.reject(new Error('IndexedDB open failed'))
    }
    expect(await openWith(sourceFor({ store, ...pairing }))).toBe('retry-later')
  })
})
