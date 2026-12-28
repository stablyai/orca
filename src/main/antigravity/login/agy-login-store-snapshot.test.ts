import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { credential } from '../accounts/native-account-test-fixtures'
import { parseAntigravityNativeCredential } from '../credentials/native-credential-codec'
import {
  ANTIGRAVITY_LEGACY_TOKEN_FILE,
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  ANTIGRAVITY_UNIFIED_TOKEN_FILE
} from '../credentials/native-credential-slot'
import * as fileCredentials from '../credentials/native-file-credentials'
import * as linuxCredentials from '../credentials/native-linux-credentials'
import { agyLoginStores, readAgyLoginStoreSnapshot } from './agy-login-store-snapshot'

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  'reads Linux fallback unified login snapshots and keeps locked or unconfirmed keyrings unreadable',
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-agy-snapshot-'))
    roots.push(home)
    const appData = join(home, '.gemini', 'antigravity-cli')
    const cacheDir = join(appData, 'cache')
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
    const unifiedToken = JSON.stringify({
      ...JSON.parse(credential('linux-unified')),
      unified: true
    })
    const unifiedPath = join(appData, ANTIGRAVITY_UNIFIED_TOKEN_FILE)
    const markerPath = join(cacheDir, 'antigravity-keyring-unavailable')
    writeFileSync(unifiedPath, unifiedToken, { mode: 0o600 })
    writeFileSync(join(appData, ANTIGRAVITY_UNIFIED_SESSION_FILE), '', { mode: 0o600 })
    writeFileSync(markerPath, '', { mode: 0o600 })

    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    vi.spyOn(fileCredentials, 'antigravityUsesFileStoreAsync').mockResolvedValue(false)
    const linuxSpy = vi
      .spyOn(linuxCredentials, 'readAntigravityLinuxCredential')
      .mockResolvedValue(null)
    const [store] = agyLoginStores(home)

    const fallback = await readAgyLoginStoreSnapshot(store)
    expect(fallback.readable).toBe(true)
    expect(fallback.slot).toBe('unified')
    expect(fallback.grantId).toMatch(/^file:unified:/)
    expect(linuxSpy).not.toHaveBeenCalled()

    // Without the timeout marker, missing secret-tool must stay unreadable even if unified is empty and legacy exists.
    rmSync(markerPath)
    writeFileSync(unifiedPath, '', { mode: 0o600 })
    writeFileSync(join(appData, ANTIGRAVITY_LEGACY_TOKEN_FILE), credential('stale-legacy'), {
      mode: 0o600
    })
    linuxSpy.mockRejectedValue(
      new linuxCredentials.AntigravityKeyringToolMissingError('secret-tool', 'secret-tool missing')
    )
    expect(await readAgyLoginStoreSnapshot(store)).toMatchObject({
      contents: 'unreadable',
      grantId: null,
      readable: false
    })

    // A locked keyring must never count as signed out.
    writeFileSync(unifiedPath, unifiedToken, { mode: 0o600 })
    linuxSpy.mockRejectedValue(new Error('Your Linux keyring is locked'))
    expect(await readAgyLoginStoreSnapshot(store)).toMatchObject({
      contents: 'unreadable',
      grantId: null,
      readable: false
    })

    // Unified file gone while its session flag remains: must stay unreadable (never signed out or
    // crediting a stale legacy file) when the keyring is locked, slow, holds a login, or lacks secret-tool.
    rmSync(unifiedPath)
    const legacyPath = join(appData, ANTIGRAVITY_LEGACY_TOKEN_FILE)
    const unconfirmedKeyringStates: (() => void)[] = [
      () => linuxSpy.mockRejectedValue(new Error('Your Linux keyring is locked')),
      () => linuxSpy.mockRejectedValue(new Error('Timed out waiting for Linux Secret Service')),
      () =>
        linuxSpy.mockResolvedValue(parseAntigravityNativeCredential(credential('keyring-login'))),
      () =>
        linuxSpy.mockRejectedValue(
          new linuxCredentials.AntigravityKeyringToolMissingError(
            'secret-tool',
            'secret-tool missing'
          )
        )
    ]
    for (const hasLegacyFile of [false, true]) {
      if (hasLegacyFile) {
        writeFileSync(legacyPath, credential('stale-legacy'), { mode: 0o600 })
      } else {
        rmSync(legacyPath, { force: true })
      }
      for (const setupKeyring of unconfirmedKeyringStates) {
        setupKeyring()
        expect(await readAgyLoginStoreSnapshot(store)).toMatchObject({
          contents: 'unreadable',
          grantId: null,
          readable: false
        })
      }
    }

    // Once the keyring is confirmed absent/empty, the remaining legacy file is readable.
    linuxSpy.mockResolvedValue(null)
    const confirmedLegacy = await readAgyLoginStoreSnapshot(store)
    expect(confirmedLegacy.readable).toBe(true)
    expect(confirmedLegacy.slot).toBe('legacy')
    expect(confirmedLegacy.grantId).toMatch(/^file:legacy:/)
  }
)
