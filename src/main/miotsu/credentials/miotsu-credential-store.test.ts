import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseDiscoveryManifestJson } from '../../../shared/saelix-connect/discovery-manifest'
import { miotsuCredentialKey } from '../../../shared/miotsu/miotsu-credential-key'
import type { MiotsuStoredConnection } from '../../../shared/miotsu/miotsu-credential-types'
import {
  manifestFromFixture,
  memorySecretStore,
  readTree,
  temporaryCredentialStore,
  TEST_INSTALLATION,
  TEST_MANIFEST_ORIGIN,
  testToken
} from './miotsu-credential-test-fixture'

const API_BASE_URL = `${TEST_MANIFEST_ORIGIN}/api/integrations/saelix-connect/v1`
const MANIFEST = fixtureManifest()

function fixtureManifest() {
  const parsed = parseDiscoveryManifestJson(JSON.stringify(manifestFromFixture()), {
    manifestOrigin: TEST_MANIFEST_ORIGIN
  })
  if (!parsed.ok) {
    throw new Error('the checked-in Miotsu manifest fixture is invalid')
  }
  return parsed.manifest
}

describe('Miotsu credential store', () => {
  it('round-trips a sealed token keyed by installation, origin and account', async () => {
    const { store } = await temporaryCredentialStore()
    const key = miotsuCredentialKey(TEST_INSTALLATION, TEST_MANIFEST_ORIGIN, 'work')
    const token = testToken()

    await store.saveToken(key, token)

    expect(await store.readToken(key)).toBe(token)
    expect(await store.hasToken(key)).toBe(true)
    expect(store.storageRefusal()).toBeNull()
  })

  it('keeps a second account on the same instance as a separate credential', async () => {
    const { store } = await temporaryCredentialStore()
    const work = miotsuCredentialKey(TEST_INSTALLATION, TEST_MANIFEST_ORIGIN, 'work')
    const personal = miotsuCredentialKey(TEST_INSTALLATION, TEST_MANIFEST_ORIGIN, 'personal')
    const workToken = testToken()
    const personalToken = testToken()

    await store.saveToken(work, workToken)
    await store.saveToken(personal, personalToken)

    expect(await store.readToken(work)).toBe(workToken)
    expect(await store.readToken(personal)).toBe(personalToken)
    expect(workToken).not.toBe(personalToken)
  })

  it('refuses to save when the host has no OS-keychain sealing', async () => {
    const { store, directory } = await temporaryCredentialStore(
      memorySecretStore({ kind: 'none', reason: 'no OS keychain is available' })
    )
    const key = miotsuCredentialKey(TEST_INSTALLATION, TEST_MANIFEST_ORIGIN)

    await expect(store.saveToken(key, testToken())).rejects.toMatchObject({
      code: 'keychain_unavailable'
    })

    expect(await readdir(directory)).toEqual([])
    expect(store.protection()).toEqual({
      kind: 'unavailable',
      reason: 'no OS keychain is available'
    })
  })

  it('writes connection metadata without ever writing the token', async () => {
    const { store, directory } = await temporaryCredentialStore()
    const key = miotsuCredentialKey(TEST_INSTALLATION, TEST_MANIFEST_ORIGIN, 'work')
    const token = testToken()

    await store.saveToken(key, token)
    await store.saveConnection(storedConnection('work'))

    expect(await store.getConnection(key)).toMatchObject({
      installationId: TEST_INSTALLATION,
      apiOrigin: TEST_MANIFEST_ORIGIN,
      account: 'work'
    })
    const files = await readTree(directory)
    expect(files.some((file) => file.text.includes(token))).toBe(false)
    expect(files.some((file) => file.path.endsWith('connections.json'))).toBe(true)
    expect(files.some((file) => file.path.endsWith('.enc'))).toBe(true)
  })

  it('serializes concurrent saves of different accounts without losing an entry', async () => {
    const { store, directory } = await temporaryCredentialStore()
    await Promise.all([
      store.saveConnection(storedConnection('work')),
      store.saveConnection(storedConnection('personal'))
    ])

    const connections = await store.listConnections()
    expect(connections.map((connection) => connection.account).sort()).toEqual(['personal', 'work'])
    expect(await readdir(join(directory, 'miotsu')).catch(() => [])).toEqual(
      expect.arrayContaining(['connections.json'])
    )
  })
})

function storedConnection(account: string): MiotsuStoredConnection {
  return {
    version: 1,
    installationId: TEST_INSTALLATION,
    apiOrigin: TEST_MANIFEST_ORIGIN,
    account,
    apiBaseUrl: API_BASE_URL,
    manifestOrigin: TEST_MANIFEST_ORIGIN,
    webOrigin: TEST_MANIFEST_ORIGIN,
    loopbackHttp: false,
    authentication: { type: 'api-key', header: 'x-api-key' },
    pinnedAddresses: { 'miotsu.example.test': ['93.184.216.34'] },
    level: 4,
    scopes: ['project:read', 'issue:read'],
    expiresAt: null,
    connectedAt: '2026-01-01T00:00:00.000Z',
    lastVerifiedAt: null,
    manifest: MANIFEST
  }
}
