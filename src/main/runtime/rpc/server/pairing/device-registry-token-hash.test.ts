import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from '../../../../orca-profiles/managed-policy/managed-policy-state'
import { parseRawManagedPolicy } from '../../../../../shared/orca-profiles/orca-managed-policy'
import { removeTreeSync } from '../../../../../shared/file-write/windows-transient-lock-removal'
import * as secureFile from '../../../../../shared/secure-storage/secure-file'
import { classifyE2EEAuth } from '../../mobile/e2ee/mobile-e2ee-auth-validation'
import { devicePrincipalOf, fingerprintAuthenticatedPairingCredential } from './device-principal'
import { DeviceRegistry } from './device-registry'
import { MAX_PAIRING_TOKEN_LENGTH } from './device-token-hash'
import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'

const REPLACEMENT_TOKEN = '1'.repeat(48)

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-device-token-hash-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  resetManagedPolicyStateForTests()
  removeTreeSync(dir)
})

function readRawRegistry(): string {
  return readFileSync(join(dir, DEVICE_REGISTRY_FILENAME), 'utf8')
}

describe('hashed bearer tokens in orca-devices.json', () => {
  it('withholds saved phone credentials without revoking keys or blocking a paired desktop', () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Phone', 'mobile')
    const desktop = registry.addDevice('Desktop', 'runtime')
    const key = registry.forkDeviceKey(
      phone.deviceId,
      Buffer.alloc(32, 7).toString('base64'),
      'Phone'
    )

    setManagedPolicyStateForTests(parseRawManagedPolicy({ disableMobileAccess: true }, 'linux-etc'))
    const restricted = new DeviceRegistry(dir)
    expect(restricted.validateToken(phone.token)).toBeNull()
    expect(restricted.lookupDeviceKey(key.deviceId)).toEqual({ kind: 'refused' })
    expect(restricted.validateToken(desktop.token)?.deviceId).toBe(desktop.deviceId)

    resetManagedPolicyStateForTests()
    const restored = new DeviceRegistry(dir)
    expect(restored.validateToken(phone.token)?.deviceId).toBe(phone.deviceId)
    expect(restored.lookupDeviceKey(key.deviceId).kind).toBe('found')
  })

  it('stores only SHA-256 hashes on disk while authenticating across restarts', () => {
    const registry = new DeviceRegistry(dir)
    const paired = registry.addDevice('Phone', 'mobile')
    const unscanned = registry.addDevice('Printed QR', 'runtime')
    registry.updateLastSeen(paired.deviceId)

    // Paired devices drop their plaintext token from memory too.
    expect(registry.getSessionToken(paired.deviceId)).toBeUndefined()
    // Pending offers remain reusable in memory during the same session.
    expect(registry.getSessionToken(unscanned.deviceId)).toBe(unscanned.token)

    // Exchanging a ticket stores only exchangeTokenHash, never plaintext.
    registry.exchangePairingTicket(paired.deviceId, paired.token, REPLACEMENT_TOKEN)

    const rawBeforeRestart = readRawRegistry()
    expect(rawBeforeRestart).not.toContain(paired.token)
    expect(rawBeforeRestart).not.toContain(unscanned.token)
    expect(rawBeforeRestart).not.toContain(REPLACEMENT_TOKEN)
    expect(rawBeforeRestart).not.toContain('"token":')
    expect(rawBeforeRestart).not.toContain('"exchangeToken":')

    // After restart, both the unscanned pre-restart QR and the exchanged replacement authenticate.
    const reloaded = new DeviceRegistry(dir)
    expect(reloaded.validateToken(unscanned.token)?.deviceId).toBe(unscanned.deviceId)

    const promoted = reloaded.validateToken(REPLACEMENT_TOKEN)
    expect(promoted?.deviceId).toBe(paired.deviceId)
    expect(devicePrincipalOf(promoted!, REPLACEMENT_TOKEN).callerFingerprint).toBe(
      fingerprintAuthenticatedPairingCredential(paired.token)
    )
    expect(reloaded.validateToken(paired.token)).toBeNull()
    expect(readRawRegistry()).not.toContain(REPLACEMENT_TOKEN)
  })

  it('migrates legacy plaintext rows on startup without breaking existing pairings', () => {
    const legacyToken = 'legacy-paired-device-token-0123456789abcdef'
    const legacyExchange = 'a'.repeat(48)
    const path = join(dir, DEVICE_REGISTRY_FILENAME)
    writeFileSync(
      path,
      JSON.stringify([
        {
          deviceId: 'legacy-phone',
          name: 'Old iPhone',
          token: legacyToken,
          scope: 'mobile',
          pairedAt: 1000,
          lastSeenAt: 2000
        },
        {
          deviceId: 'legacy-exchanging',
          name: 'Old Desktop',
          token: 'b'.repeat(48),
          exchangeToken: legacyExchange,
          ticket: true,
          ticketFirstSeenAt: 2000,
          scope: 'runtime',
          pairedAt: 1000,
          lastSeenAt: 2000
        }
      ])
    )

    const registry = new DeviceRegistry(dir)

    // Disk file is migrated in place so no plaintext bearer tokens remain at rest.
    const raw = readRawRegistry()
    expect(raw).not.toContain(legacyToken)
    expect(raw).not.toContain(legacyExchange)
    expect(raw).not.toContain('"token":')
    expect(raw).not.toContain('"exchangeToken":')

    // Existing paired phone still authenticates with the exact same callerFingerprint.
    const phone = registry.validateToken(legacyToken)
    expect(phone?.deviceId).toBe('legacy-phone')
    expect(devicePrincipalOf(phone!, legacyToken).callerFingerprint).toBe(
      fingerprintAuthenticatedPairingCredential(legacyToken)
    )

    // Pending legacy exchange still promotes cleanly.
    const desktop = registry.validateToken(legacyExchange)
    expect(desktop?.deviceId).toBe('legacy-exchanging')
    expect(registry.validateToken('b'.repeat(48))).toBeNull()
  })

  it('preserves delegated phone callerFingerprint across host restarts without plaintext tokens', () => {
    const registry = new DeviceRegistry(dir)
    const desktop = registry.addDevice('Desktop', 'runtime')
    registry.updateLastSeen(desktop.deviceId)

    const [first] = registry.upsertDelegatedMobileDevices(desktop, [
      { phoneKey: 'phone-1', name: 'Pixel' }
    ])
    const [second] = registry.upsertDelegatedMobileDevices(desktop, [
      { phoneKey: 'phone-1', name: 'Pixel' }
    ])

    expect(first?.token).toBeDefined()
    expect(second?.token).toBe(first?.token)
    expect(second?.credentialRevision).toBeUndefined()
    expect(readRawRegistry()).not.toContain(first!.token)
    expect(registry.validateToken(first!.token)?.deviceId).toBe(first!.deviceId)
    const originalFingerprint = fingerprintAuthenticatedPairingCredential(first!.token)

    // After a host restart, the delegated row rotates its token while preserving callerFingerprint.
    const afterFirstRestart = new DeviceRegistry(dir)
    const [third] = afterFirstRestart.upsertDelegatedMobileDevices(desktop, [
      { phoneKey: 'phone-1', name: 'Pixel' }
    ])
    expect(third?.deviceId).toBe(first?.deviceId)
    expect(third?.token).not.toBe(first?.token)
    expect(third?.credentialRevision).toBe(1)
    expect(devicePrincipalOf(third!, third!.token).callerFingerprint).toBe(originalFingerprint)
    expect(readRawRegistry()).not.toContain(third!.token)

    // A second restart still preserves the exact original callerFingerprint.
    const afterSecondRestart = new DeviceRegistry(dir)
    const [fourth] = afterSecondRestart.upsertDelegatedMobileDevices(desktop, [
      { phoneKey: 'phone-1', name: 'Pixel' }
    ])
    expect(fourth?.deviceId).toBe(first?.deviceId)
    expect(fourth?.credentialRevision).toBe(2)
    expect(devicePrincipalOf(fourth!, fourth!.token).callerFingerprint).toBe(originalFingerprint)
    expect(afterSecondRestart.validateToken(fourth!.token)?.deviceId).toBe(first!.deviceId)
  })

  it('replaces unreusable pre-restart pending offers instead of accumulating across serve restarts', () => {
    const firstBoot = new DeviceRegistry(dir)
    const offer1 = firstBoot.getOrCreatePendingDevice('Headless', 'runtime')
    expect(firstBoot.listPendingDevices('runtime')).toHaveLength(1)

    const secondBoot = new DeviceRegistry(dir)
    const offer2 = secondBoot.getOrCreatePendingDevice('Headless', 'runtime')
    expect(offer2.deviceId).not.toBe(offer1.deviceId)
    expect(secondBoot.listPendingDevices('runtime')).toHaveLength(1)
    expect(secondBoot.validateToken(offer1.token)).toBeNull()
    expect(secondBoot.validateToken(offer2.token)?.deviceId).toBe(offer2.deviceId)

    const thirdBoot = new DeviceRegistry(dir)
    const offer3 = thirdBoot.getOrCreatePendingDevice('Headless', 'runtime')
    expect(thirdBoot.listPendingDevices('runtime')).toHaveLength(1)
    expect(thirdBoot.validateToken(offer3.token)?.deviceId).toBe(offer3.deviceId)
  })

  it('keeps orca-devices.json intact when startup hash migration fails on a partially corrupt registry', () => {
    const legacyToken = 'legacy-paired-phone-token-0123456789abcdef'
    writeFileSync(
      join(dir, DEVICE_REGISTRY_FILENAME),
      JSON.stringify([
        {
          deviceId: 'legacy-phone',
          name: 'iPhone',
          token: legacyToken,
          scope: 'mobile',
          pairedAt: 1000,
          lastSeenAt: 2000
        },
        { deviceId: 'corrupt-row', bogus: true }
      ])
    )
    vi.spyOn(secureFile, 'writeDurableSecureJsonFile').mockImplementationOnce(() => {
      throw new Error('disk full')
    })

    const firstBoot = new DeviceRegistry(dir)
    expect(firstBoot.validateToken(legacyToken)?.deviceId).toBe('legacy-phone')
    expect(
      readdirSync(dir).some((name) => name.startsWith(`${DEVICE_REGISTRY_FILENAME}.corrupt-`))
    ).toBe(true)

    // Restarting after the interrupted startup write must still load and authenticate the phone, then migrate cleanly.
    const nextBoot = new DeviceRegistry(dir)
    expect(nextBoot.validateToken(legacyToken)?.deviceId).toBe('legacy-phone')
    const raw = readRawRegistry()
    expect(raw).not.toContain(legacyToken)
    expect(raw).not.toContain('"token":')
  })

  it('rejects oversized bearer token candidates at the E2EE auth and registry boundaries', () => {
    const oversized = 'x'.repeat(MAX_PAIRING_TOKEN_LENGTH + 1)
    expect(
      classifyE2EEAuth(JSON.stringify({ type: 'e2ee_auth', deviceToken: oversized }), null)
    ).toEqual({ kind: 'invalid' })
    expect(
      classifyE2EEAuth(
        JSON.stringify({
          type: 'e2ee_auth',
          v: 2,
          transcriptHashB64: 'hash',
          deviceToken: oversized
        }),
        { transcriptHashB64: 'hash' }
      )
    ).toEqual({ kind: 'invalid' })

    const registry = new DeviceRegistry(dir)
    const device = registry.addDevice('Phone', 'mobile')
    expect(registry.validateToken(oversized)).toBeNull()
    expect(registry.validateToken(device.token)?.deviceId).toBe(device.deviceId)
  })
})
