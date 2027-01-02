import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'

import { join } from 'node:path'

import { tmpdir } from 'node:os'

import { DEVICE_REGISTRY_FILENAME } from './mobile-pairing-files'

import {
  E2EE_KEYPAIR_FILENAME,
  readProfileRuntimePublicKey
} from '#shared/remote-runtime/host-store/runtime-e2ee-keypair-file'

import { loadOrCreateE2EEKeypair } from './e2ee-keypair'

import { installFakeAppEnvironment } from '../../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'

// Simulate app.setName changing userData; distinct directories work even on case-insensitive filesystems.
const appState = { userData: '' }

// getPath uses AppEnvironment; safeStorage still calls Electron directly.
installFakeAppEnvironment({ getPath: () => appState.userData })

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

describe('mobile pairing userData path stability', () => {
  let root: string
  let canonicalDir: string
  let lateDir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-pairing-path-'))
    canonicalDir = join(root, 'userdata-early')
    lateDir = join(root, 'userdata-late')
    mkdirSync(canonicalDir, { recursive: true })
    mkdirSync(lateDir, { recursive: true })
    // Global beforeEach reinstalls its own environment.
    installFakeAppEnvironment({ getPath: () => appState.userData })
    vi.resetModules()
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    vi.resetModules()
  })

  it('migrates existing mobile pairing files from the late path as an all-or-nothing pair', async () => {
    appState.userData = canonicalDir
    const {
      initDataPath,
      getCanonicalUserDataPath,
      migrateMobilePairingDataToCanonicalUserDataPath
    } = await import('../../../../persistence/loading-store/user-data-path')
    initDataPath()

    appState.userData = lateDir
    const lateDevices = JSON.stringify([
      {
        deviceId: 'late-phone',
        name: 'iPhone',
        token: 'late-token',
        scope: 'mobile',
        pairedAt: 1,
        lastSeenAt: 2
      }
    ])
    const lateKeypair = JSON.stringify({
      v: 1,
      publicKeyB64: Buffer.from(new Uint8Array(32).fill(1)).toString('base64'),
      secretKeyB64: Buffer.from(new Uint8Array(32).fill(2)).toString('base64')
    })
    writeFileSync(join(lateDir, DEVICE_REGISTRY_FILENAME), lateDevices)
    writeFileSync(join(lateDir, E2EE_KEYPAIR_FILENAME), lateKeypair)

    migrateMobilePairingDataToCanonicalUserDataPath(appState.userData)

    expect(readFileSync(join(canonicalDir, DEVICE_REGISTRY_FILENAME), 'utf-8')).toBe(lateDevices)
    expect(readFileSync(join(canonicalDir, E2EE_KEYPAIR_FILENAME), 'utf-8')).toBe(lateKeypair)

    const { DeviceRegistry } = await import('./device-registry')
    const registry = new DeviceRegistry(getCanonicalUserDataPath())
    expect(registry.validateToken('late-token')?.deviceId).toBe('late-phone')
    const canonicalDevicesAfterLoad = readFileSync(
      join(canonicalDir, DEVICE_REGISTRY_FILENAME),
      'utf-8'
    )

    writeFileSync(join(lateDir, DEVICE_REGISTRY_FILENAME), JSON.stringify([]))
    migrateMobilePairingDataToCanonicalUserDataPath(appState.userData)
    expect(readFileSync(join(canonicalDir, DEVICE_REGISTRY_FILENAME), 'utf-8')).toBe(
      canonicalDevicesAfterLoad
    )
  })

  it('rolls back the first copy when the second file fails to migrate', async () => {
    // Partial copy splits registry/key and blocks migration retries via the existing-target guard.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      appState.userData = canonicalDir
      const { initDataPath, migrateMobilePairingDataToCanonicalUserDataPath } =
        await import('../../../../persistence/loading-store/user-data-path')
      initDataPath()

      appState.userData = lateDir
      writeFileSync(join(lateDir, DEVICE_REGISTRY_FILENAME), JSON.stringify([]))
      // A folder in the key's place exists but cannot be read as a file.
      mkdirSync(join(lateDir, E2EE_KEYPAIR_FILENAME))

      expect(() => migrateMobilePairingDataToCanonicalUserDataPath(appState.userData)).not.toThrow()

      expect(errorSpy).toHaveBeenCalled()
      expect(existsSync(join(canonicalDir, DEVICE_REGISTRY_FILENAME))).toBe(false)
      expect(existsSync(join(canonicalDir, E2EE_KEYPAIR_FILENAME))).toBe(false)
    } finally {
      errorSpy.mockRestore()
    }
  })

  // Each damage either cut off every paired device or destroyed the only copy of the key.
  const PAIR = {
    v: 1,
    publicKeyB64: 'V9tLNZ8jrl4Ubk4lEgVnBHIlBjSMFQwUdT0Mkz0E1CE=',
    secretKeyB64: 'CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk='
  }
  const WHOLE = JSON.stringify(PAIR, null, 2)

  it.each([
    ['a byte-order mark', `\uFEFF${WHOLE}`, true],
    ['no closing brace', WHOLE.slice(0, -2), true],
    ['no public key', JSON.stringify({ ...PAIR, publicKeyB64: undefined }), true],
    ['a secret cut short', WHOLE.slice(0, -10), false],
    ['two different secrets', `${WHOLE}${WHOLE.replace('CQkJ', 'CAgI')}`, false],
    ['only zero bytes', '\0'.repeat(144), false],
    ['too many bytes', WHOLE.padEnd(9000), false]
  ])('keeps a damaged key file with %s and serves one lasting key', (_name, damaged, sameKey) => {
    const logs = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')]
    logs.forEach((log) => log.mockImplementation(() => {}))
    try {
      writeFileSync(join(canonicalDir, E2EE_KEYPAIR_FILENAME), damaged)

      const served = loadOrCreateE2EEKeypair(canonicalDir).publicKeyB64

      expect(served === PAIR.publicKeyB64).toBe(sameKey)
      // Older versions read the file as plain JSON.
      expect(readProfileRuntimePublicKey(canonicalDir)?.toString('base64')).toBe(served)
      expect(loadOrCreateE2EEKeypair(canonicalDir).publicKeyB64).toBe(served)
      const kept = readdirSync(canonicalDir).filter((name) => name.includes('.corrupt-'))
      expect(kept.map((name) => readFileSync(join(canonicalDir, name), 'utf-8'))).toEqual([damaged])
      expect(JSON.stringify(logs.flatMap((log) => log.mock.calls))).not.toContain('CQkJ')
    } finally {
      logs.forEach((log) => log.mockRestore())
    }
  })
})
