import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebLinkExchange } from '../../pairing/web-runtime-environment'
import { createMemoryWebDeviceKeyStore, type WebDeviceKeyStore } from './web-device-key-store'
import { linkExchangeCredentialSource } from './web-link-exchange'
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

// The host retired the link for this token, so a dial with the link would end this page's access.
it('keeps a traded token when pairing another link in another tab removes its record', () => {
  let stored: WebLinkExchange | null = null
  const source = linkExchangeCredentialSource({
    linkToken: 'link',
    read: () => stored,
    save: (exchange) => {
      stored = exchange
    }
  })
  expect(source.linkExchanged?.('own')).toBe(true)
  stored = null
  expect(source.nextPlan(true)).toEqual({ kind: 'legacy-token', deviceToken: 'own' })
})

// Staying on the link here would leave it valid although this page used it.
it('signs in with a traded token that is not stored because its pairing was cleared', () => {
  const source = linkExchangeCredentialSource({
    linkToken: 'link',
    read: () => null,
    save: () => {}
  })
  expect(source.linkExchanged?.('own')).toBe(true)
  expect(source.nextPlan(true)).toEqual({ kind: 'legacy-token', deviceToken: 'own' })
})

// The host keeps the first token asked for; asking with another leaves the used link valid.
it('asks again with the token it proposed, whatever another tab stores or clears', () => {
  let stored: WebLinkExchange | null = null
  const source = linkExchangeCredentialSource({
    linkToken: 'link',
    read: () => stored,
    save: (exchange) => {
      stored = exchange
    }
  })
  const first = source.nextPlan(true)
  expect(first).toEqual({
    kind: 'legacy-token',
    deviceToken: 'link',
    replacement: expect.any(String)
  })
  stored = { deviceToken: 'theirs' }
  expect(source.nextPlan(true)).toEqual(first)
  stored = null
  expect(source.nextPlan(true)).toEqual(first)
})

// A dial must still open a socket while storage cannot be read.
it('keeps signing in with its traded token while storage cannot be read', () => {
  let readable = true
  const source = linkExchangeCredentialSource({
    linkToken: 'link',
    read: () => {
      if (!readable) {
        throw new Error('blocked')
      }
      return null
    },
    save: () => {}
  })
  expect(source.linkExchanged?.('own')).toBe(true)
  readable = false
  expect(source.nextPlan(true)).toEqual({ kind: 'legacy-token', deviceToken: 'own' })
  expect(source.nextPlan(false)).toEqual({ kind: 'legacy-token', deviceToken: 'own' })
})

// The token is stored although the save failed later, so staying on the link would leave it valid.
it('signs in with a traded token that was stored before its save failed', () => {
  let stored: WebLinkExchange | null = null
  const source = linkExchangeCredentialSource({
    linkToken: 'link',
    read: () => stored,
    save: (exchange) => {
      stored = exchange
      throw new Error('quota')
    }
  })
  expect(source.linkExchanged?.('own')).toBe(true)
})
