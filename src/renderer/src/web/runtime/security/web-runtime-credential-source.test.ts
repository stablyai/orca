import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryWebDeviceKeyStore, type WebDeviceKeyStore } from './web-device-key-store'
import { resolveWebRuntimeAuthRejection } from './web-runtime-auth-verdict'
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
}) {
  return createWebRuntimeCredentialSource({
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
    forgetPairing: vi.fn()
  })
}

async function migrateOnce(store: WebDeviceKeyStore, pairingRevision: number): Promise<void> {
  const source = sourceFor({ store, deviceToken: 'old-code', pairingRevision })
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

  it('retries when the key store cannot be read, since the key may still exist', async () => {
    const store = {
      ...createMemoryWebDeviceKeyStore(),
      get: () => Promise.reject(new Error('IndexedDB open failed'))
    }
    expect(await openWith(sourceFor({ store, ...pairing }))).toBe('retry-later')
  })
})

describe('a paired browser that opens a used pairing link', () => {
  // Losing this key locks the browser out until someone makes a new link on the host.
  it('keeps the key it signs in with and uses it once the link is refused', async () => {
    const store = createMemoryWebDeviceKeyStore()
    await migrateOnce(store, 1)
    const source = sourceFor({ store, deviceToken: 'used-code', pairingRevision: 2 })
    const linkPlan = await source.nextPlan(true)
    expect(linkPlan).toMatchObject({ kind: 'migrate', deviceToken: 'used-code' })
    const outcome = await resolveWebRuntimeAuthRejection(
      linkPlan,
      { kind: 'rejected', type: 'e2ee_error', errorCode: 'unauthorized' },
      source
    )
    expect(outcome).toEqual({ kind: 'retry' })
    expect(await source.nextPlan(true)).toMatchObject({ kind: 'device-key', deviceId: 'keyed-1' })
  })
})
