import { hkdfSync, pbkdf2Sync } from 'node:crypto'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { readChromiumLocalStateDpapiKey } from '../../../windows-dpapi/chromium-local-state-key'
import { unprotectWindowsDpapiCurrentUser } from '../../../windows-dpapi/current-user-unprotect'
import { diag } from '../browser-cookie-import-diagnostics'
import {
  CHROMIUM_BROWSERS,
  browserRootPath,
  type DetectedBrowser
} from './browser-cookie-source-profiles'
import type { EncryptionKeyResult } from './chromium-encryption-key-contract'
import { readLinuxBrowserSecrets } from './linux-browser-secrets'

const PBKDF2_ITERATIONS = 1003
const PBKDF2_KEY_LENGTH = 16
const PBKDF2_SALT = 'saltysalt'
// Chromium's SecretPortalKeyProvider derives the v12 key from the portal secret with these.
const PORTAL_HKDF_SALT = 'fdo_portal_secret_salt'
const PORTAL_HKDF_INFO = 'HKDF-SHA-256 AES-256-GCM'

// Why async: macOS can hold `security` open on a keychain prompt; main must stay responsive meanwhile.
async function runKeychainCommand(
  program: string,
  args: readonly string[],
  timeoutMs: number
): Promise<string> {
  const result = await runProcess({ program, args, timeoutMs })
  if (result.code !== 0 || result.timedOut) {
    throw Object.assign(new Error(`${program} exited with code ${result.code ?? 'unknown'}`), {
      stderr: result.stderr
    })
  }
  return result.stdout.trim()
}

export async function getEncryptionKey(
  keychainService: string,
  keychainAccount: string,
  browser?: Pick<DetectedBrowser, 'family'>
): Promise<EncryptionKeyResult | null> {
  if (process.platform === 'darwin') {
    return getMacEncryptionKey(keychainService, keychainAccount)
  }
  if (process.platform === 'linux') {
    const browserDef = CHROMIUM_BROWSERS.find((b) => b.family === browser?.family)
    const applications = browserDef?.linuxKeyringApplications ?? [
      browserDef?.linuxKeyringApplication ?? keychainAccount.toLowerCase().replaceAll(' ', '')
    ]
    return getLinuxEncryptionKey(
      keychainService,
      keychainAccount,
      applications,
      browserDef?.linuxKwalletEntry,
      browserDef?.linuxPortalAppIds
    )
  }
  if (process.platform === 'win32' && browser) {
    return getWindowsEncryptionKey(browser)
  }
  return null
}

export async function getMacEncryptionKey(
  keychainService: string,
  keychainAccount: string
): Promise<EncryptionKeyResult | null> {
  try {
    const raw = await runKeychainCommand(
      'security',
      ['find-generic-password', '-s', keychainService, '-a', keychainAccount, '-w'],
      30_000
    )
    return {
      mode: 'aes-128-cbc',
      keysByVersion: {
        v10: pbkdf2Sync(raw, PBKDF2_SALT, PBKDF2_ITERATIONS, PBKDF2_KEY_LENGTH, 'sha1')
      }
    }
  } catch {
    return null
  }
}

export async function getLinuxEncryptionKey(
  keychainService: string,
  keychainAccount: string,
  applications: readonly string[],
  kwalletEntry?: { service: string; folder: string },
  portalAppIds: readonly string[] = []
): Promise<EncryptionKeyResult> {
  // Linux v10 uses "peanuts"; v11 needs the Safe Storage password; v12 needs the desktop portal secret.
  const deriveCbcKey = (password: string | Buffer) =>
    pbkdf2Sync(password, PBKDF2_SALT, 1, PBKDF2_KEY_LENGTH, 'sha1')
  const emptyPasswordKey = deriveCbcKey('')
  const secrets = await readLinuxBrowserSecrets({
    keychainService,
    keychainAccount,
    applications,
    kwalletEntry,
    portalAppIds
  })
  const portalKeys = secrets.portalSecrets.map((secret) =>
    Buffer.from(hkdfSync('sha256', secret, PORTAL_HKDF_SALT, PORTAL_HKDF_INFO, 32))
  )
  if (!secrets.password) {
    diag('  Linux cookie encryption key unavailable — v11 cookies need the empty-password key')
  }
  return {
    mode: 'aes-128-cbc',
    keysByVersion: {
      v10: deriveCbcKey('peanuts'),
      ...(secrets.password ? { v11: deriveCbcKey(secrets.password) } : {})
    },
    // Chromium wrote these when its keyring returned an empty password.
    hostVerifiedKeysByVersion: { v10: emptyPasswordKey, v11: emptyPasswordKey },
    ...(portalKeys.length > 0 ? { portalKeys } : {}),
    ...(secrets.password
      ? portalKeys.length > 0
        ? {}
        : { keyringFailure: secrets.portalFailure ?? 'key-unavailable' }
      : {
          keyringUnavailable: true,
          // A locked portal secret also means a locked keyring, even if the password lookup failed otherwise.
          keyringFailure:
            secrets.portalFailure === 'keyring-locked'
              ? 'keyring-locked'
              : (secrets.failure ?? 'key-unavailable')
        })
  }
}

export async function getWindowsEncryptionKey(
  browser: Pick<DetectedBrowser, 'family'>
): Promise<EncryptionKeyResult | null> {
  const browserDef = CHROMIUM_BROWSERS.find((b) => b.family === browser.family)
  if (!browserDef) {
    return null
  }
  const root = await browserRootPath(browserDef)
  if (!root) {
    return null
  }

  try {
    const localStateKey = await readChromiumLocalStateDpapiKey(join(root, 'Local State'))
    if (localStateKey.status !== 'ok') {
      return null
    }

    const key = await unprotectWindowsDpapiCurrentUser(localStateKey.wrappedKey)
    if (!key) {
      diag('  Windows DPAPI key extraction failed: DPAPI refused the key blob')
      return null
    }

    return { key, mode: 'aes-256-gcm' }
  } catch (err) {
    diag(`  Windows DPAPI key extraction failed: ${String(err)}`)
    return null
  }
}
