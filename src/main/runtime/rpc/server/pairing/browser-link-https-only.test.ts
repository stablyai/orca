// HTTPS-only is a persisted desktop opt-in enforced at the offer mint: native pairing keeps
// working, but no plain-HTTP browser link leaves the host outside loopback.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrcaRuntimeRpcServer } from '../runtime-rpc'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

let directory: string
let dataFile: string
let store: Store
let server: OrcaRuntimeRpcServer

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-browser-link-https-only-'))
  dataFile = join(directory, 'state.json')
  store = createSqliteTestStore(Store, { dataFile })
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(store),
    userDataPath: directory,
    enableWebSocket: true,
    wsPort: 0,
    webClientRoot: directory
  })
  await server.start()
})

afterEach(async () => {
  await server.stop()
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

function mintRuntime(address: string, httpsOnly?: boolean) {
  return server.createPairingOffer({
    address,
    scope: 'runtime',
    name: 'Runtime https-only test',
    ...(httpsOnly === undefined ? {} : { httpsOnly })
  })
}

describe('HTTPS-only browser links', () => {
  it('uses the committed policy while a disabling write is tentative and rolls back', async () => {
    await store.updateSettingsAndFlush({ runtimePairingHttpsOnly: true })
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let entered!: () => void
    const started = new Promise<void>((resolve) => (entered = resolve))
    const original = store.runDurableMutation
    // The gate holds the real mutation after it has changed the live settings.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate mock drives the real mutate callback and implements the store's runDurableMutation signature.
    store.runDurableMutation = (async (mutate: () => { rollback?: () => void }) => {
      const mutation = mutate()
      entered()
      await gate
      mutation.rollback?.()
      throw new Error('write failed')
    }) as typeof store.runDurableMutation
    const write = store.updateSettingsAndFlush({ runtimePairingHttpsOnly: false })
    const failure = expect(write).rejects.toThrow('write failed')
    await started
    expect(store.getSettings().runtimePairingHttpsOnly).toBe(false)
    const offer = mintRuntime('192.168.1.20')
    expect(offer).toMatchObject({
      available: true,
      webClientUrl: null,
      browserLinkUnavailableReason: 'https_only_required'
    })
    release()
    await failure
    store.runDurableMutation = original
    expect(store.getSettings().runtimePairingHttpsOnly).toBe(true)
    expect(mintRuntime('192.168.1.20')).toMatchObject({ available: true, webClientUrl: null })
  })
  it('keeps the default plain-HTTP LAN browser link when the setting is off', () => {
    const offer = mintRuntime('192.168.1.20')
    expect(offer.available).toBe(true)
    if (!offer.available) {
      throw new Error('offer unavailable')
    }
    expect(offer.webClientUrl).toMatch(/^http:\/\/192\.168\.1\.20:\d+\/web-index\.html#pairing=/)
    expect(offer.browserLinkUnavailableReason).toBeUndefined()
  })

  it('withholds the LAN browser link but keeps native pairing when the persisted setting is on', () => {
    store.updateSettings({ runtimePairingHttpsOnly: true })
    store.flushOrThrow()
    expect(readPersistedState(dataFile).settings.runtimePairingHttpsOnly).toBe(true)

    const lan = mintRuntime('192.168.1.20')
    expect(lan.available).toBe(true)
    if (!lan.available) {
      throw new Error('offer unavailable')
    }
    expect(lan.pairingUrl).toMatch(/^orca:\/\//)
    expect(lan.webClientUrl).toBeNull()
    expect(lan.browserLinkUnavailableReason).toBe('https_only_required')

    const loopback = mintRuntime('127.0.0.1')
    if (!loopback.available) {
      throw new Error('offer unavailable')
    }
    expect(loopback.webClientUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/web-index\.html#pairing=/)

    const secure = mintRuntime('wss://orca.example.com')
    if (!secure.available) {
      throw new Error('offer unavailable')
    }
    expect(secure.webClientUrl).toMatch(/^https:\/\/orca\.example\.com\/web-index\.html#pairing=/)
  })

  it('lets a one-shot caller tighten but never loosen the persisted setting', () => {
    const tightened = mintRuntime('192.168.1.20', true)
    if (!tightened.available) {
      throw new Error('offer unavailable')
    }
    expect(tightened.webClientUrl).toBeNull()
    expect(tightened.browserLinkUnavailableReason).toBe('https_only_required')

    store.updateSettings({ runtimePairingHttpsOnly: true })
    const loosened = mintRuntime('192.168.1.20', false)
    if (!loosened.available) {
      throw new Error('offer unavailable')
    }
    expect(loosened.webClientUrl).toBeNull()
    expect(loosened.browserLinkUnavailableReason).toBe('https_only_required')
  })

  it('preserves the effective value when a malformed update tries to overwrite it', () => {
    store.updateSettings({ runtimePairingHttpsOnly: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliberately malformed write; the store boundary must refuse to flip the value.
    store.updateSettings({ runtimePairingHttpsOnly: 'yes' as unknown as boolean })
    expect(store.getSettings().runtimePairingHttpsOnly).toBe(true)

    const offer = mintRuntime('192.168.1.20')
    if (!offer.available) {
      throw new Error('offer unavailable')
    }
    expect(offer.webClientUrl).toBeNull()
    expect(offer.browserLinkUnavailableReason).toBe('https_only_required')
  })

  it('keeps the valid default off after a malformed update on a fresh store', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliberately malformed write; the store boundary must refuse to flip the value.
    store.updateSettings({ runtimePairingHttpsOnly: 'yes' as unknown as boolean })
    expect(store.getSettings().runtimePairingHttpsOnly).toBe(false)

    const offer = mintRuntime('192.168.1.20')
    if (!offer.available) {
      throw new Error('offer unavailable')
    }
    expect(offer.webClientUrl).toMatch(/^http:\/\/192\.168\.1\.20:\d+\/web-index\.html#pairing=/)
  })

  it('fails closed at mint when the persisted value is malformed', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates a malformed persisted value reaching the fail-closed reader.
    const settings = store.getSettings() as { runtimePairingHttpsOnly: unknown }
    settings.runtimePairingHttpsOnly = 'yes'
    expect(store.getSettings().runtimePairingHttpsOnly).toBe('yes')

    const offer = mintRuntime('192.168.1.20')
    if (!offer.available) {
      throw new Error('offer unavailable')
    }
    expect(offer.webClientUrl).toBeNull()
    expect(offer.browserLinkUnavailableReason).toBe('https_only_required')
  })

  it('fails closed at mint when the policy read throws', () => {
    store.getSettledRuntimePairingHttpsOnly = () => {
      throw new Error('settings read failed')
    }

    const lan = mintRuntime('192.168.1.20')
    if (!lan.available) {
      throw new Error('offer unavailable')
    }
    expect(lan.pairingUrl).toMatch(/^orca:\/\//)
    expect(lan.webClientUrl).toBeNull()
    expect(lan.browserLinkUnavailableReason).toBe('https_only_unreadable')

    const explicit = mintRuntime('192.168.1.20', true)
    if (!explicit.available) {
      throw new Error('offer unavailable')
    }
    expect(explicit.browserLinkUnavailableReason).toBe('https_only_required')

    const loopback = mintRuntime('127.0.0.1')
    if (!loopback.available) {
      throw new Error('offer unavailable')
    }
    expect(loopback.webClientUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/web-index\.html#pairing=/)

    const secure = mintRuntime('wss://orca.example.com')
    if (!secure.available) {
      throw new Error('offer unavailable')
    }
    expect(secure.webClientUrl).toMatch(/^https:\/\/orca\.example\.com\/web-index\.html#pairing=/)
  })

  it('rejects IPv4-compatible and DNS-alias loopback spellings at mint ingress when on', () => {
    store.updateSettings({ runtimePairingHttpsOnly: true })

    const compatible = mintRuntime('::127.0.0.1')
    if (!compatible.available) {
      throw new Error('offer unavailable')
    }
    expect(compatible.pairingUrl).toMatch(/^orca:\/\//)
    expect(compatible.webClientUrl).toBeNull()
    expect(compatible.browserLinkUnavailableReason).toBe('https_only_required')

    const alias = mintRuntime('lvh.me')
    if (!alias.available) {
      throw new Error('offer unavailable')
    }
    expect(alias.webClientUrl).toBeNull()
    expect(alias.browserLinkUnavailableReason).toBe('https_only_required')

    const mapped = mintRuntime('::ffff:127.0.0.1')
    if (!mapped.available) {
      throw new Error('offer unavailable')
    }
    expect(mapped.webClientUrl).toMatch(/^http:\/\/\[::ffff:7f00:1\]:\d+\/web-index\.html#pairing=/)
  })

  it('leaves mobile pairing untouched by the browser-link policy', () => {
    store.updateSettings({ runtimePairingHttpsOnly: true })
    const offer = server.createPairingOffer({
      address: '192.168.1.20',
      scope: 'mobile',
      name: 'Phone https-only test'
    })
    expect(offer.available).toBe(true)
    if (!offer.available) {
      throw new Error('offer unavailable')
    }
    expect(offer.webClientUrl).toBeNull()
    expect(offer.browserLinkUnavailableReason).toBeUndefined()
  })
})
