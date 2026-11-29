import { credentialFileExists, inCredentialFileOrder } from '../credentials/credential-file-io'
import { lstat, mkdir, readFile, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { writeCredentialFileAtomic } from '../credentials/integration-credential-file'
import type { AntigravityAccountSummary } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { readPrivateWindowsCredentialFile } from '../../shared/secure-storage/windows-credential-file-io'

export type StoredAntigravityUsage = {
  target: RateLimitRuntimeTarget
  rateLimits: ProviderRateLimits
}
export type StoredAntigravityAccount = Omit<AntigravityAccountSummary, 'usage'> & {
  credentials: string
  /** Last verified reading per runtime this account was read on. */
  usage?: StoredAntigravityUsage[]
}
/** agy's login as Orca last read it, keyed by the fingerprint its keychain item had then, so a
 *  later listing can name it without reading the secret, which may raise a keychain dialog. */
export type VerifiedAntigravityLogin = {
  fingerprint: string
  email: string | null
  subject: string | null
  authMethod: string
  accountId: string | null
}
export type AntigravityAccountVault = {
  accounts: StoredAntigravityAccount[]
  selectedAccountId: string | null
  /** Older builds drop it when they write the vault; Orca then reads the login again on request. */
  verifiedLogin?: VerifiedAntigravityLogin
}
export type AntigravityAccountStore = {
  read(): Promise<AntigravityAccountVault>
  write(vault: AntigravityAccountVault): Promise<void>
}

const MAX_VAULT_BYTES = 4 * 1024 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAccount(value: unknown): value is StoredAntigravityAccount {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    (value.email === null || typeof value.email === 'string') &&
    (value.subject === null || typeof value.subject === 'string') &&
    typeof value.authMethod === 'string' &&
    typeof value.createdAt === 'number' &&
    typeof value.updatedAt === 'number' &&
    typeof value.credentials === 'string'
  )
}

const nullableString = (value: unknown): boolean => value === null || typeof value === 'string'

function isVerifiedLogin(value: unknown): value is VerifiedAntigravityLogin {
  return (
    isRecord(value) &&
    typeof value.fingerprint === 'string' &&
    nullableString(value.email) &&
    nullableString(value.subject) &&
    typeof value.authMethod === 'string' &&
    nullableString(value.accountId)
  )
}

function isRateLimitWindow(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.usedPercent === 'number' &&
    Number.isFinite(value.usedPercent) &&
    value.usedPercent >= 0 &&
    value.usedPercent <= 100 &&
    typeof value.windowMinutes === 'number' &&
    Number.isFinite(value.windowMinutes) &&
    value.windowMinutes >= 0 &&
    (value.resetsAt === null ||
      (typeof value.resetsAt === 'number' && Number.isFinite(value.resetsAt))) &&
    (value.resetDescription === null || typeof value.resetDescription === 'string')
  )
}

function isRateLimitBucket(value: unknown): boolean {
  return (
    isRateLimitWindow(value) &&
    isRecord(value) &&
    typeof value.name === 'string' &&
    value.name.length > 0 &&
    (value.group === undefined || typeof value.group === 'string') &&
    (value.windowName === undefined || typeof value.windowName === 'string')
  )
}

export function isStoredAntigravityUsage(value: unknown): value is StoredAntigravityUsage {
  return (
    isRecord(value) &&
    isRecord(value.target) &&
    (value.target.runtime === 'host' || value.target.runtime === 'wsl') &&
    (value.target.wslDistro === null || typeof value.target.wslDistro === 'string') &&
    isRecord(value.rateLimits) &&
    value.rateLimits.provider === 'antigravity' &&
    value.rateLimits.status === 'ok' &&
    value.rateLimits.error === null &&
    (value.rateLimits.session === null || isRateLimitWindow(value.rateLimits.session)) &&
    (value.rateLimits.weekly === null || isRateLimitWindow(value.rateLimits.weekly)) &&
    Array.isArray(value.rateLimits.buckets) &&
    value.rateLimits.buckets.length > 0 &&
    value.rateLimits.buckets.every(isRateLimitBucket) &&
    typeof value.rateLimits.updatedAt === 'number' &&
    Number.isFinite(value.rateLimits.updatedAt)
  )
}

function requireProtection(): void {
  const secrets = getSecretStore()
  if (!secrets.isEncryptionAvailable() || secrets.describeProtectionGap() !== null) {
    throw new Error(
      'Protected secret storage is unavailable; Antigravity accounts were not changed.'
    )
  }
}

export function createEncryptedAntigravityAccountStore(
  path: string,
  parseCredential = parseAntigravityNativeCredential
): AntigravityAccountStore {
  return {
    async read() {
      return inCredentialFileOrder(`${path}.mutation`, async () => {
        if (!(await credentialFileExists(path))) {
          return { accounts: [], selectedAccountId: null }
        }
        requireProtection()
        try {
          const stat = await lstat(path)
          if (
            !stat.isFile() ||
            stat.size > MAX_VAULT_BYTES ||
            (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
          ) {
            throw new Error('unsafe vault')
          }
          const raw =
            process.platform === 'win32'
              ? await readPrivateWindowsCredentialFile(path, MAX_VAULT_BYTES)
              : await readFile(path)
          if (!raw) {
            throw new Error('vault disappeared')
          }
          const value: unknown = JSON.parse(getSecretStore().decryptString(raw))
          if (
            !isRecord(value) ||
            !Array.isArray(value.accounts) ||
            !value.accounts.every(isAccount) ||
            (value.selectedAccountId !== null && typeof value.selectedAccountId !== 'string')
          ) {
            throw new Error('invalid vault')
          }
          const ids = new Set(value.accounts.map((account) => account.id))
          if (
            ids.size !== value.accounts.length ||
            (value.selectedAccountId !== null && !ids.has(value.selectedAccountId))
          ) {
            throw new Error('invalid selection')
          }
          for (const account of value.accounts) {
            const credential = parseCredential(account.credentials)
            // agy refreshes drop the id_token, so a saved account may hold a credential without one.
            if (
              credential.authMethod !== account.authMethod ||
              (credential.identity !== null && credential.identity.subject !== account.subject)
            ) {
              throw new Error('inconsistent identity')
            }
          }
          for (const account of value.accounts) {
            // A malformed reading is only a lost cache entry, never a reason to reject the vault.
            if (account.usage !== undefined) {
              account.usage = Array.isArray(account.usage)
                ? account.usage.filter(isStoredAntigravityUsage)
                : []
            }
          }
          return {
            accounts: value.accounts,
            selectedAccountId: value.selectedAccountId,
            // A malformed cache only costs a read on request, so it never fails the vault.
            ...(isVerifiedLogin(value.verifiedLogin)
              ? {
                  verifiedLogin: {
                    fingerprint: value.verifiedLogin.fingerprint,
                    email: value.verifiedLogin.email,
                    subject: value.verifiedLogin.subject,
                    authMethod: value.verifiedLogin.authMethod,
                    accountId: value.verifiedLogin.accountId
                  }
                }
              : {})
          }
        } catch {
          throw new Error(
            'Antigravity account snapshots could not be read; the existing vault was preserved.'
          )
        }
      })
    },
    async write(vault) {
      return inCredentialFileOrder(`${path}.mutation`, async () => {
        requireProtection()
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        try {
          const encrypted = getSecretStore().encryptString(JSON.stringify(vault))
          if (encrypted.length > MAX_VAULT_BYTES) {
            throw new Error('vault exceeds readable size')
          }
          await writeCredentialFileAtomic(path, encrypted, undefined, true)
          if (process.platform !== 'win32' && ((await stat(path)).mode & 0o077) !== 0) {
            throw new Error('unsafe permissions')
          }
        } catch {
          throw new Error('Antigravity account snapshots could not be saved.')
        }
      })
    }
  }
}
