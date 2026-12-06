import {
  credentialFileExists,
  inCredentialFileOrder,
  stageCredentialFile
} from '../credentials/credential-file-io'
import { lstat, mkdir, readFile, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { writeCredentialFileAtomic } from '../credentials/integration-credential-file'
import type { AntigravityAccountSummary } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import { MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH } from '../../shared/agent-accounts/managed-account-display-names'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { readPrivateWindowsCredentialFile } from '../../shared/secure-storage/windows-credential-file-io'
import {
  normalizeAntigravityProxyBypassRules,
  normalizeAntigravityProxyUrl
} from '../../shared/agent-accounts/antigravity/antigravity-account-proxy'
import {
  sanitizeStoredAntigravityUsage,
  type StoredAntigravityUsage
} from './native-account-usage-reading'

export type { StoredAntigravityUsage }

export const INVALID_ANTIGRAVITY_PROXY_SENTINEL = '__orca_invalid_proxy__' as const

export type StoredAntigravityAccount = AntigravityAccountSummary & {
  credentials: string
  /** Last-known successful quota readings cached per runtime target so inactive rows never swap agy's login. */
  usage?: StoredAntigravityUsage[]
  /** Encrypted plaintext proxy URL (may contain user:pass). Never projected to IPC/renderer. */
  proxyUrl?: string
  /** Normalized semicolon-separated bypass rules. */
  proxyBypassRules?: string
}
/** agy's login as Orca last read it, keyed by the fingerprint its keychain item had then, so a
 *  later listing can name it without reading the secret, which may raise a keychain dialog. */
export type VerifiedAntigravityLogin = {
  fingerprint: string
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

function sanitizeStoredDisplayName(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH
    ? trimmed
    : undefined
}

function sanitizeStoredProxyFields(
  rawProxyUrl: unknown,
  rawProxyBypassRules: unknown,
  rawProxyInvalid: unknown
): Pick<StoredAntigravityAccount, 'proxyUrl' | 'proxyBypassRules' | 'proxyInvalid'> {
  if (rawProxyUrl === undefined || rawProxyUrl === '') {
    if (rawProxyInvalid === true) {
      return { proxyUrl: INVALID_ANTIGRAVITY_PROXY_SENTINEL, proxyInvalid: true }
    }
    return {}
  }
  if (typeof rawProxyUrl !== 'string' || rawProxyUrl === INVALID_ANTIGRAVITY_PROXY_SENTINEL) {
    return { proxyUrl: INVALID_ANTIGRAVITY_PROXY_SENTINEL, proxyInvalid: true }
  }
  const normalizedUrl = normalizeAntigravityProxyUrl(rawProxyUrl)
  if (!normalizedUrl.ok || !normalizedUrl.value) {
    return { proxyUrl: INVALID_ANTIGRAVITY_PROXY_SENTINEL, proxyInvalid: true }
  }
  const normalizedBypass = normalizeAntigravityProxyBypassRules(rawProxyBypassRules)
  if (!normalizedBypass.ok) {
    return { proxyUrl: INVALID_ANTIGRAVITY_PROXY_SENTINEL, proxyInvalid: true }
  }
  return {
    proxyUrl: normalizedUrl.value,
    ...(normalizedBypass.value ? { proxyBypassRules: normalizedBypass.value } : {})
  }
}

function isVerifiedLogin(value: unknown): value is VerifiedAntigravityLogin {
  return (
    isRecord(value) &&
    typeof value.fingerprint === 'string' &&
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

function requireProtection(): void {
  const secrets = getSecretStore()
  // A gap alone is not a refusal: a headless server seals with a key kept beside its credential
  // directory and always reports that gap, so gating on the gap makes saving impossible there (#50266).
  // Writers here differ by what they promise: profile-cloud-session-sealing.ts accepts the same
  // kinds, mcp-server-set-key-secret.ts demands a real OS keychain, and
  // browser-password-vault-file.ts refuses on any gap. Kind `none` is the Electron `basic_text`
  // backend, whose built-in key leaves the file readable — and a store that cannot describe its
  // seal is treated as unsealed, per the SecretStore contract.
  const sealing = secrets.describeSealing?.()
  if (!secrets.isEncryptionAvailable() || sealing?.kind === 'none' || !sealing) {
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
          const raw =
            process.platform === 'win32'
              ? await readPrivateWindowsCredentialFile(path, MAX_VAULT_BYTES)
              : await readFile(path)
          if (!raw) {
            throw new Error('vault disappeared')
          }
          stage = 'decryption'
          const decrypted = getSecretStore().decryptString(raw)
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
          return {
            accounts: value.accounts.map(
              ({
                usage,
                displayName,
                proxyUrl,
                proxyBypassRules,
                proxyInvalid,
                proxyDisplay: _proxyDisplay,
                proxyHasCredentials: _proxyHasCredentials,
                ...account
              }: StoredAntigravityAccount & {
                usage?: unknown
                displayName?: unknown
                proxyUrl?: unknown
                proxyBypassRules?: unknown
                proxyInvalid?: unknown
                proxyDisplay?: unknown
                proxyHasCredentials?: unknown
              }) => {
                const validUsage = sanitizeStoredAntigravityUsage(usage)
                const validDisplayName = sanitizeStoredDisplayName(displayName)
                const proxyFields = sanitizeStoredProxyFields(
                  proxyUrl,
                  proxyBypassRules,
                  proxyInvalid
                )
                return {
                  ...account,
                  ...(validDisplayName ? { displayName: validDisplayName } : {}),
                  ...(validUsage ? { usage: validUsage } : {}),
                  ...proxyFields
                }
              }
            ),
            selectedAccountId: value.selectedAccountId,
            ...(typeof value.pendingAutomaticSelection === 'string' &&
            ids.has(value.pendingAutomaticSelection)
              ? { pendingAutomaticSelection: value.pendingAutomaticSelection }
              : {}),
            ...(Array.isArray(value.accountOrder) &&
            value.accountOrder.every((id): id is string => typeof id === 'string')
              ? { accountOrder: value.accountOrder }
              : {}),
            // A malformed cache only costs a read on request, so it never fails the vault.
            ...(isVerifiedLogin(value.verifiedLogin)
              ? {
                  verifiedLogin: {
                    fingerprint: value.verifiedLogin.fingerprint,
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
    async write(vault) {
      return inCredentialFileOrder(`${path}.mutation`, async () => {
        requireProtection()
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        try {
          const encrypted = getSecretStore().encryptString(JSON.stringify(vault))
          if (encrypted.length > MAX_VAULT_BYTES) {
            throw new Error('vault exceeds readable size')
          }
          await (vault.pendingAutomaticSelection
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
