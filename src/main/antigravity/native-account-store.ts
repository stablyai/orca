import { privateEntry, readPrivateBytes } from './antigravity-private-file'
import * as files from '../credentials/credential-file-io'
import { lstat, mkdir, readFile, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  getSecretStore,
  type AsyncSecretProtectionAdapter,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { writeCredentialFileAtomic } from '../credentials/integration-credential-file'
import type { AntigravityAccountSummary } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import { MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH } from '../../shared/agent-accounts/managed-account-display-names'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { readPrivateWindowsCredentialFile } from '../../shared/secure-storage/windows-credential-file-io'
import {
  sanitizeStoredAntigravityUsage,
  type StoredAntigravityUsage
} from './native-account-usage-reading'
import { sanitizeDriftingAccountIds } from './native-account-drift'
import { sanitizeRemovedLoginGrants } from './native-account-removed-logins'

export type { StoredAntigravityUsage }

export type StoredAntigravityAccount = AntigravityAccountSummary & {
  credentials: string
  /** Last-known successful quota readings cached per runtime target so inactive rows never swap agy's login. */
  usage?: StoredAntigravityUsage[]
  /** When usage last found this login signed out; a later saved credential (`updatedAt`) or ok reading clears it. */
  signedOutAt?: number
}
/** agy's login as Orca last read it, keyed by the fingerprint its keychain item had then, so a
 *  later listing can name it without reading the secret, which may raise a keychain dialog. */
export type VerifiedAntigravityLogin = {
  fingerprint: string
  /** The keychain item's `cdat`, which agy's in-place token refreshes keep. */
  createdAt?: string
  email: string | null
  subject: string | null
  authMethod: string
  accountId: string | null
  /** Digest of the checked OAuth grant, retained only in the encrypted vault. */
  oauthGrant?: string
  /** When the login's access token expires; absent where agy saved none, and in older vaults. */
  expiresAt?: number
  /** The login has no refresh token, so agy can't renew it once its access token expires. */
  cannotRefresh?: true
  /** Read by a build that records the two fields above; older builds' entries say nothing of them. */
  expiryRead?: true
}
export type AntigravityAccountVault = {
  accounts: StoredAntigravityAccount[]
  accountOrder?: string[]
  selectedAccountId: string | null
  pendingAutomaticSelection?: string
  /** Saved accounts whose Orca-started agy processes ran under `selectedAccountId` and may have
   *  written their login back before a launch verified `selectedAccountId`. */
  driftingAccountIds?: string[]
  /** Grant digests of removed accounts, so a login agy writes back isn't saved again by a switch. */
  removedLoginGrants?: string[]
  /** Older builds drop it when they write the vault; Orca then reads the login again on request. */
  verifiedLogin?: VerifiedAntigravityLogin
}
export type AntigravityAccountStore = {
  read(options?: { upgrade: true }): Promise<AntigravityAccountVault>
  write(vault: AntigravityAccountVault, check?: () => Promise<void>): Promise<void>
}

const MAX_VAULT_BYTES = 4 * 1024 * 1024
const ASYNC_VAULT_CRYPTO_TIMEOUT_MS = 10_000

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

function sanitizeStoredDisplayName(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH
    ? trimmed
    : undefined
}

function isVerifiedLogin(value: unknown): value is VerifiedAntigravityLogin {
  return (
    isRecord(value) &&
    typeof value.fingerprint === 'string' &&
    (value.createdAt === undefined || typeof value.createdAt === 'string') &&
    nullableString(value.email) &&
    nullableString(value.subject) &&
    typeof value.authMethod === 'string' &&
    nullableString(value.accountId) &&
    (value.oauthGrant === undefined ||
      (typeof value.oauthGrant === 'string' && /^[a-f0-9]{64}$/.test(value.oauthGrant))) &&
    (value.expiresAt === undefined || Number.isFinite(value.expiresAt)) &&
    (value.cannotRefresh === undefined || value.cannotRefresh === true) &&
    (value.expiryRead === undefined || value.expiryRead === true)
  )
}

export const PROTECTION_UNAVAILABLE_ERROR =
  'Protected secret storage is unavailable; Antigravity accounts were not changed.'

async function withVaultCryptoDeadline<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('vault crypto timed out')), timeoutMs)
        timer.unref?.()
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function ensureVaultProtection(
  secrets: SecretStore,
  timeoutMs: number
): Promise<AsyncSecretProtectionAdapter | null> {
  if (process.platform === 'darwin' && secrets.asyncProtection) {
    const available = await withVaultCryptoDeadline(
      secrets.asyncProtection.isProtectedAsync(),
      timeoutMs
    ).catch(() => false)
    if (!available) {
      throw new Error(PROTECTION_UNAVAILABLE_ERROR)
    }
    return secrets.asyncProtection
  }
  // A gap alone is not a refusal: a headless server seals with a key kept beside its credential
  // directory and always reports that gap, so gating on the gap makes saving impossible there (#50266).
  // Writers here differ by what they promise: profile-cloud-session-sealing.ts accepts the same
  // kinds, mcp-server-set-key-secret.ts demands a real OS keychain, and
  // browser-password-vault-file.ts refuses on any gap. Kind `none` is the Electron `basic_text`
  // backend, whose built-in key leaves the file readable — and a store that cannot describe its
  // seal is treated as unsealed, per the SecretStore contract.
  const sealing = secrets.describeSealing?.()
  if (!secrets.isEncryptionAvailable() || sealing?.kind === 'none' || !sealing) {
    throw new Error(PROTECTION_UNAVAILABLE_ERROR)
  }
  return null
}

export function createEncryptedAntigravityAccountStore(
  path: string,
  parseCredential = parseAntigravityNativeCredential,
  cryptoTimeoutMs = ASYNC_VAULT_CRYPTO_TIMEOUT_MS
): AntigravityAccountStore {
  return {
    async read(options) {
      return files.inCredentialFileOrder(`${path}.mutation`, async () => {
        const upgrade = options?.upgrade ? await privateEntry(path) : undefined
        if (options?.upgrade ? !upgrade : !(await files.credentialFileExists(path))) {
          return { accounts: [], selectedAccountId: null }
        }
        const secrets = getSecretStore()
        const asyncProtection = await ensureVaultProtection(secrets, cryptoTimeoutMs)
        let stage: 'file access' | 'decryption' | 'JSON parsing' | 'account validation' =
          'file access'
        try {
          const stat = upgrade ?? (await lstat(path))
          if (
            !stat.isFile() ||
            stat.size > MAX_VAULT_BYTES ||
            (process.platform !== 'win32' && (Number(stat.mode) & 0o077) !== 0)
          ) {
            throw new Error('unsafe vault')
          }
          const raw =
            process.platform === 'win32'
              ? await readPrivateWindowsCredentialFile(path, MAX_VAULT_BYTES)
              : upgrade
                ? await readPrivateBytes(path, upgrade, MAX_VAULT_BYTES)
                : await readFile(path)
          if (!raw) {
            throw new Error('vault disappeared')
          }
          stage = 'decryption'
          const decrypted = asyncProtection
            ? await withVaultCryptoDeadline(asyncProtection.unsealAsync(raw), cryptoTimeoutMs)
            : secrets.decryptString(raw)
          stage = 'JSON parsing'
          const value: unknown = JSON.parse(decrypted)
          stage = 'account validation'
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
            // agy refreshes drop the id_token, so a saved account may hold a credential without one,
            // and one saved before Google named it has no subject to check.
            if (
              credential.authMethod !== account.authMethod ||
              (credential.identity !== null &&
                account.subject !== null &&
                credential.identity.subject !== account.subject)
            ) {
              throw new Error('inconsistent identity')
            }
          }
          const driftingAccountIds = sanitizeDriftingAccountIds(
            value.driftingAccountIds,
            value.selectedAccountId,
            ids
          )
          const removedLoginGrants = sanitizeRemovedLoginGrants(value.removedLoginGrants)
          return {
            accounts: value.accounts.map(
              ({
                usage,
                displayName,
                signedOutAt,
                ...account
              }: StoredAntigravityAccount & {
                usage?: unknown
                displayName?: unknown
                signedOutAt?: unknown
              }) => {
                const validUsage = sanitizeStoredAntigravityUsage(usage)
                const validDisplayName = sanitizeStoredDisplayName(displayName)
                return {
                  ...account,
                  ...(validDisplayName ? { displayName: validDisplayName } : {}),
                  ...(validUsage ? { usage: validUsage } : {}),
                  ...(typeof signedOutAt === 'number' && Number.isFinite(signedOutAt)
                    ? { signedOutAt }
                    : {})
                }
              }
            ),
            selectedAccountId: value.selectedAccountId,
            ...(typeof value.pendingAutomaticSelection === 'string' &&
            ids.has(value.pendingAutomaticSelection)
              ? { pendingAutomaticSelection: value.pendingAutomaticSelection }
              : {}),
            ...(driftingAccountIds.length > 0 ? { driftingAccountIds } : {}),
            ...(removedLoginGrants.length > 0 ? { removedLoginGrants } : {}),
            ...(Array.isArray(value.accountOrder) &&
            value.accountOrder.every((id): id is string => typeof id === 'string')
              ? { accountOrder: value.accountOrder }
              : {}),
            // A malformed cache only costs a read on request, so it never fails the vault.
            ...(isVerifiedLogin(value.verifiedLogin)
              ? {
                  verifiedLogin: {
                    fingerprint: value.verifiedLogin.fingerprint,
                    ...(value.verifiedLogin.createdAt
                      ? { createdAt: value.verifiedLogin.createdAt }
                      : {}),
                    email: value.verifiedLogin.email,
                    subject: value.verifiedLogin.subject,
                    authMethod: value.verifiedLogin.authMethod,
                    accountId: value.verifiedLogin.accountId,
                    ...(value.verifiedLogin.oauthGrant
                      ? { oauthGrant: value.verifiedLogin.oauthGrant }
                      : {}),
                    ...(value.verifiedLogin.expiresAt === undefined
                      ? {}
                      : { expiresAt: value.verifiedLogin.expiresAt }),
                    ...(value.verifiedLogin.cannotRefresh ? { cannotRefresh: true as const } : {}),
                    ...(value.verifiedLogin.expiryRead ? { expiryRead: true as const } : {})
                  }
                }
              : {})
          }
        } catch {
          throw new Error(
            `Antigravity account snapshots could not be read (failed stage: ${stage}); the existing vault was preserved.`
          )
        }
      })
    },
    async write(vault, check) {
      return files.inCredentialFileOrder(`${path}.mutation`, async () => {
        const secrets = getSecretStore()
        const asyncProtection = await ensureVaultProtection(secrets, cryptoTimeoutMs)
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        try {
          const serialized = JSON.stringify(vault)
          const encrypted = asyncProtection
            ? await withVaultCryptoDeadline(asyncProtection.sealAsync(serialized), cryptoTimeoutMs)
            : secrets.encryptString(serialized)
          if (encrypted.length > MAX_VAULT_BYTES) {
            throw new Error('vault exceeds readable size')
          }
          await check?.()
          await (vault.pendingAutomaticSelection
            ? files.inCredentialFileOrder(path, () =>
                files.stageCredentialFile(path, encrypted, {
                  durable: true,
                  requirePrivateWindowsFile: true
                })
              )
            : writeCredentialFileAtomic(path, encrypted, undefined, true))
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
