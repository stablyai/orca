import { pbkdf2Sync } from 'node:crypto'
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
import type { LinuxCookieKeyFailure } from '../../../../shared/browser/workspaces/browser-workspace-types'

const PBKDF2_ITERATIONS = 1003
const PBKDF2_KEY_LENGTH = 16
const PBKDF2_SALT = 'saltysalt'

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
      browserDef?.linuxKwalletEntry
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

function isKdeDesktopSession(): boolean {
  const desktop = `${process.env.XDG_CURRENT_DESKTOP ?? ''} ${process.env.DESKTOP_SESSION ?? ''}`
  return process.env.KDE_FULL_SESSION === 'true' || /\bkde\b|\bplasma\b/i.test(desktop)
}

export async function getLinuxEncryptionKey(
  keychainService: string,
  keychainAccount: string,
  applications: string | readonly string[] = keychainAccount.toLowerCase().replaceAll(' ', ''),
  kwalletEntry?: { service: string; folder: string }
): Promise<EncryptionKeyResult | null> {
  // Linux v10 uses "peanuts"; v11 requires OS key storage, and CBC cannot authenticate a wrong key.
  const v10Key = pbkdf2Sync('peanuts', PBKDF2_SALT, 1, PBKDF2_KEY_LENGTH, 'sha1')
  const appNames = typeof applications === 'string' ? [applications] : applications

  let keyringPassword = ''
  let keyringFailure: LinuxCookieKeyFailure = 'key-unavailable'
  const secretToolLookups: string[][] = [
    ['lookup', 'service', keychainService, 'account', keychainAccount],
    ...appNames.map((app) => ['lookup', 'application', app])
  ]
  // Bound total secret-tool wait across all fallbacks while still trying later application names on a timeout.
  const deadline = Date.now() + 8_000
  for (const args of secretToolLookups) {
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      break
    }
    try {
      keyringPassword = await runKeychainCommand('secret-tool', args, Math.min(5_000, remainingMs))
      if (keyringPassword) {
        break
      }
    } catch (error) {
      if (typeof error === 'object' && error !== null) {
        if ('code' in error && error.code === 'ENOENT') {
          keyringFailure = 'secret-tool-missing'
          break
        }
        if (
          'stderr' in error &&
          typeof error.stderr === 'string' &&
          /dismissed|cancel|denied|locked/i.test(error.stderr)
        ) {
          keyringFailure = 'keyring-locked'
          break
        }
      }
    }
  }

  // Only probe KWallet inside a KDE session so non-KDE desktops never spawn kwalletd dialogs.
  if (!keyringPassword && kwalletEntry && isKdeDesktopSession()) {
    try {
      const candidate = await runKeychainCommand(
        'kwallet-query',
        ['-r', kwalletEntry.service, '-f', kwalletEntry.folder, 'kdewallet'],
        15_000
      )
      if (candidate && !/^Failed to read/i.test(candidate)) {
        keyringPassword = candidate
      }
    } catch {
      /* KWallet unavailable or locked */
    }
  }

  if (!keyringPassword) {
    diag('  Linux cookie encryption key unavailable — v11 cookies cannot be decrypted')
    return {
      mode: 'aes-128-cbc',
      keysByVersion: { v10: v10Key },
      keyringUnavailable: true,
      keyringFailure
    }
  }

  const v11Key = pbkdf2Sync(keyringPassword, PBKDF2_SALT, 1, PBKDF2_KEY_LENGTH, 'sha1')
  return { mode: 'aes-128-cbc', keysByVersion: { v10: v10Key, v11: v11Key } }
}

export async function getWindowsEncryptionKey(
  browser: Pick<DetectedBrowser, 'family'>
): Promise<EncryptionKeyResult | null> {
  const browserDef = CHROMIUM_BROWSERS.find((b) => b.family === browser.family)
  if (!browserDef) {
    return null
  }
  const root = browserRootPath(browserDef)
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
      diag('  Windows DPAPI key extraction failed: PowerShell exited non-zero')
      return null
    }

    return { key, mode: 'aes-256-gcm' }
  } catch (err) {
    diag(`  Windows DPAPI key extraction failed: ${String(err)}`)
    return null
  }
}
