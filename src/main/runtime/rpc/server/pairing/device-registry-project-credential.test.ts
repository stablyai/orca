import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import { DeviceRegistry } from './device-registry'
import { hashPairingToken } from './device-token-hash'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'

// What builds from before project sharing sign a row in with (device-registry-row-validation there).
const OLDER_BUILD_AUTH_FIELDS = [
  'token',
  'tokenHash',
  'exchangeToken',
  'exchangeTokenHash',
  'credentialKind',
  'devicePublicKeyB64'
]

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-project-credential-'))
})

afterEach(() => {
  removeTreeSync(dir)
})

const registryPath = (): string => join(dir, DEVICE_REGISTRY_FILENAME)
const readRows = (): Record<string, unknown>[] => JSON.parse(readFileSync(registryPath(), 'utf8'))
const rowOf = (id: string): Record<string, unknown> =>
  readRows().find((row) => row.deviceId === id)!

describe('project-scoped credentials on disk', () => {
  it('hides restricted credentials from older builds and restores them with their restriction', () => {
    const registry = new DeviceRegistry(dir)
    const legacy = registry.addDevice('Laptop', 'runtime')
    const shared = registry.addDevice('Shared laptop', 'runtime', 'network', [], {
      projectAccess: { kind: 'projects', repoIds: ['repo-a'] }
    })
    registry.updateLastSeen(shared.deviceId)
    const publicKey = Buffer.from(nacl.sign.keyPair().publicKey).toString('base64')
    const fork = registry.forkDeviceKey(shared.deviceId, publicKey, 'Shared browser')
    // Minted by the shared client's terminal: restricted only through its ancestry.
    const minted = registry.addDevice('Minted', 'runtime', 'network', [], {
      createdByDeviceId: shared.deviceId
    })

    expect(rowOf(legacy.deviceId).tokenHash).toBe(hashPairingToken(legacy.token))
    expect(rowOf(legacy.deviceId)).not.toHaveProperty('projectScopedCredential')
    for (const id of [shared.deviceId, fork.deviceId, minted.deviceId]) {
      const row = rowOf(id)
      for (const field of OLDER_BUILD_AUTH_FIELDS) {
        expect(row).not.toHaveProperty(field)
      }
      expect(row.projectAccess).toEqual({ kind: 'projects', repoIds: ['repo-a'] })
    }

    const reloaded = new DeviceRegistry(dir)
    const signedIn = reloaded.validateToken(shared.token)!
    expect(reloaded.effectiveProjectAccessOf(signedIn)).toEqual({
      kind: 'projects',
      repoIds: ['repo-a']
    })
    expect(reloaded.validateToken(minted.token)?.deviceId).toBe(minted.deviceId)
    expect(reloaded.validateToken(legacy.token)?.projectAccess).toBeUndefined()
    const keyed = reloaded.lookupDeviceKey(fork.deviceId)
    expect(keyed.kind === 'found' && keyed.device.devicePublicKeyB64).toBe(publicKey)
    expect(keyed.kind === 'found' && keyed.device.forkedFrom).toBe(shared.deviceId)
  })

  it('never widens a container row through fields another writer put beside it', () => {
    const registry = new DeviceRegistry(dir)
    const shared = registry.addDevice('Shared laptop', 'runtime', 'network', [], {
      projectAccess: { kind: 'projects', repoIds: ['repo-a'] }
    })
    const injected = 'f'.repeat(48)
    writeFileSync(
      registryPath(),
      JSON.stringify(
        readRows().map((row) => ({
          ...row,
          tokenHash: hashPairingToken(injected),
          projectAccess: { kind: 'all' }
        }))
      )
    )

    const reloaded = new DeviceRegistry(dir)
    expect(reloaded.validateToken(injected)).toBeNull()
    const signedIn = reloaded.validateToken(shared.token)!
    expect(reloaded.effectiveProjectAccessOf(signedIn)).toEqual({ kind: 'projects', repoIds: [] })
  })
})
