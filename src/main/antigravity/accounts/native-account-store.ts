import { recordAgyAccountResult as countAgy } from '../../telemetry/agy-account-result'
import {
  credentialFileIsAbsent,
  inCredentialFileOrder,
  stageCredentialFile
} from '../../credentials/credential-file-io'
import { lstat, mkdir, readFile, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  getSecretStore,
  type AsyncSecretProtectionAdapter,
  type SecretStore
} from '../../../shared/secure-storage/secret-store'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { canRoundTripSyncSecret } from '../../credentials/saved-credential-readability'
import type { AntigravityAccountSummary } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH } from '../../../shared/agent-accounts/managed-account-display-names'
import { parseAntigravityNativeCredential } from '../credentials/native-credential-codec'
import {
  sanitizeStoredAntigravityUsage,
  type StoredAntigravityUsage
} from './native-account-usage-reading'
import { sanitizeDriftingAccountIds } from './native-account-drift'
import { sanitizeRemovedLoginGrants } from './native-account-removed-logins'
import { isPlainRecord } from '../../../shared/validation/plain-record'

export type StoredAntigravityAccount = AntigravityAccountSummary & {
  credentials: string
  /** Last-known successful quota readings cached per runtime target so inactive rows never swap agy's login. */
  usage?: StoredAntigravityUsage[]
  /** When usage last found this login signed out; a later saved credential (`updatedAt`) or ok reading clears it. */
  signedOutAt?: number
  profileOwnerMismatch?: true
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
  pendingManualSelection?: string
  /** Saved accounts whose Orca-started agy processes ran under `selectedAccountId` and may have
   *  written their login back before a launch verified `selectedAccountId`. */
  driftingAccountIds?: string[]
  /** Grant digests of removed accounts, so a login agy writes back isn't saved again by a switch. */
  removedLoginGrants?: string[]
  /** Older builds drop it when they write the vault; Orca then reads the login again on request. */
  verifiedLogin?: VerifiedAntigravityLogin
}
export type AntigravityAccountStore = {
  read(): Promise<AntigravityAccountVault>
  write(vault: AntigravityAccountVault): Promise<void>
}

const MAX_VAULT_BYTES = 4 * 1024 * 1024
const ASYNC_VAULT_CRYPTO_TIMEOUT_MS = 10_000

function isAccount(value: unknown): value is StoredAntigravityAccount {
  return (
    isPlainRecord(value) &&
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
    isPlainRecord(value) &&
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

const PROTECTION_UNAVAILABLE_ERROR =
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
): Promise<Pick<AsyncSecretProtectionAdapter, 'sealAsync' | 'unsealAsync'> | null> {
  const adapter = process.platform === 'darwin' ? secrets.asyncProtection : undefined
  if (adapter) {
    const available = await withVaultCryptoDeadline(adapter.isProtectedAsync(), timeoutMs).catch(
      () => false
    )
    if (!available) {
      throw new Error(`${PROTECTION_UNAVAILABLE_ERROR} ${adapter.describeRefusal()}`)
    }
    return adapter
  }
  // A gap alone is not a refusal: a headless server seals with a key kept beside its credential
  // directory and always reports that gap, so gating on the gap makes saving impossible there (#50266).
  // Writers here differ by what they promise: profile-cloud-session-sealing.ts accepts the same
  // kinds, mcp-server-set-key-secret.ts demands a real OS keychain, and
  // browser-password-vault-file.ts refuses on any gap. Kind `none` is the Electron `basic_text`
  // backend, whose built-in key leaves the file readable — and a store that cannot describe its
  // seal is treated as unsealed, per the SecretStore contract.
  const sealing = secrets.describeSealing?.()
  // The backend calls main asynchronously, but must use the same vault format as main.
  const format = process.platform === 'darwin' ? undefined : 'electron-sync'
  if (!secrets.isEncryptionAvailable(format) || sealing?.kind === 'none' || !sealing) {
    throw new Error(PROTECTION_UNAVAILABLE_ERROR)
  }
  const seal = secrets.encryptStringAsync?.bind(secrets)
  const unseal = secrets.decryptStringAsync?.bind(secrets)
  if (seal && unseal) {
    return {
      sealAsync: (plaintext) => seal(plaintext, format),
      unsealAsync: (cipher) => unseal(cipher, format)
    }
  }
  return null
}

export function createEncryptedAntigravityAccountStore(
  path: string,
  parseCredential = parseAntigravityNativeCredential,
  cryptoTimeoutMs = ASYNC_VAULT_CRYPTO_TIMEOUT_MS
): AntigravityAccountStore {
  return {
    async read() {
      return inCredentialFileOrder(`${path}.mutation`, async () => {
        if (await credentialFileIsAbsent(path)) {
          return { accounts: [], selectedAccountId: null }
        }
        const secrets = getSecretStore()
        const asyncProtection = await ensureVaultProtection(secrets, cryptoTimeoutMs)
        let stage: 'file access' | 'decryption' | 'JSON parsing' | 'account validation' =
          'file access'
        try {
          const stat = await lstat(path)
          if (
            !stat.isFile() ||
            stat.size > MAX_VAULT_BYTES ||
            (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
          ) {
            throw new Error('unsafe vault')
          }
          const raw = await readFile(path)
          stage = 'decryption'
          const decrypted = asyncProtection
            ? await withVaultCryptoDeadline(asyncProtection.unsealAsync(raw), cryptoTimeoutMs)
            : secrets.decryptString(raw)
          stage = 'JSON parsing'
          const value: unknown = JSON.parse(decrypted)
          stage = 'account validation'
          if (
            !isPlainRecord(value) ||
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
                profileOwnerMismatch,
                ...account
              }: StoredAntigravityAccount & {
                usage?: unknown
                displayName?: unknown
                signedOutAt?: unknown
                profileOwnerMismatch?: unknown
              }) => {
                const validUsage = sanitizeStoredAntigravityUsage(usage)
                const validDisplayName = sanitizeStoredDisplayName(displayName)
                return {
                  ...account,
                  ...(validDisplayName ? { displayName: validDisplayName } : {}),
                  ...(validUsage ? { usage: validUsage } : {}),
                  ...(profileOwnerMismatch === true ? { profileOwnerMismatch } : {}),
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
            ...(typeof value.pendingManualSelection === 'string' &&
            ids.has(value.pendingManualSelection)
              ? { pendingManualSelection: value.pendingManualSelection }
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
          const message = `Antigravity account snapshots could not be read (failed stage: ${stage}); the existing vault was preserved.`
          if (
            stage === 'decryption' &&
            process.platform === 'win32' &&
            !asyncProtection &&
            secrets.describeSealing?.().kind === 'os-keychain'
          ) {
            const hint = canRoundTripSyncSecret(secrets)
              ? 'Orca can decrypt new data. Check that you are using the original Windows account and Orca profile.'
              : 'Windows also failed a test with new data. Restart Orca under your original Windows account and try again.'
            throw new Error(`${message} ${hint} Keep the vault and Local State files intact.`)
          }
          throw new Error(message)
        }
      }).catch((error: unknown) => {
        countAgy('unreadable_vault')
        throw error
      })
    },
    async write(vault) {
      return inCredentialFileOrder(`${path}.mutation`, async () => {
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
          await (vault.pendingAutomaticSelection || vault.pendingManualSelection
            ? inCredentialFileOrder(path, () =>
                stageCredentialFile(path, encrypted, {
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
