import { createHash } from 'node:crypto'
import { open, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { readActiveClaudeKeychainCredentialsStrict } from '../../../claude-accounts/runtime-auth/keychain'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import { readUserClaudeConfigDir } from '../../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'

export type ClaudeOAuthCredentialSource =
  | 'scoped-keychain'
  | 'legacy-keychain'
  | 'credentials-file'
  | 'none'
export type ClaudeOAuthCredentialReadResult = {
  fileVersion?: string
  token: string | null
  hasRefreshableCredentials: boolean
  /** True when claudeAiOauth retains subscription metadata even after tokens were cleared. */
  hasSubscriptionRecord?: boolean
  /** SHA-256 hex digest of refreshToken for copied-login detection without retaining raw secrets. */
  refreshTokenHash?: string
  /** Epoch ms Claude Code stored for the access token. */
  accessTokenExpiresAt?: number
  /** Epoch ms; Claude Code 2.1.x records it beside the refresh token. */
  refreshTokenExpiresAt?: number
  /** Last plan Claude Code wrote beside this token, e.g. "pro" or "max_20x"; not live billing. */
  planType?: string
  source: ClaudeOAuthCredentialSource
  keychainUnavailable?: boolean
  unavailable?: boolean
}
type ClaudeOAuthCredentialReadOptions = {
  credentialsFileConfigDir?: string
  keychainConfigDir?: string
  forRenewalCheck?: boolean
  includeFileVersion?: boolean
  /** System Default only: a managed profile never reads another login's item. */
  unsuffixedKeychainFallback?: boolean
}
const schema = lazyZodSchema(() =>
  z.object({
    claudeAiOauth: z
      .object({
        accessToken: z.string().optional(),
        expiresAt: z.unknown().optional(),
        refreshToken: z.string().optional(),
        refreshTokenExpiresAt: z.unknown().optional(),
        // Plan metadata never decides whether the token is usable.
        subscriptionType: z.unknown().optional(),
        rateLimitTier: z.unknown().optional()
      })
      .optional()
  })
)
function expiryMs(value: unknown): number | undefined {
  const time = typeof value === 'string' && value.trim() ? Number(value) : value
  if (typeof time !== 'number' || !Number.isFinite(time)) {
    return undefined
  }
  return time >= 1e9 && time < 1e12 ? time * 1000 : time
}

export function parseClaudeOAuthCredentialsJson(
  raw: string,
  source: ClaudeOAuthCredentialSource
): ClaudeOAuthCredentialReadResult {
  try {
    const oauth = schema.parse(parseJsonWithoutByteOrderMark(raw)).claudeAiOauth
    const planType = readClaudePlanType(oauth?.subscriptionType, oauth?.rateLimitTier)
    const hasSubscriptionRecord = Boolean(
      planType || (typeof oauth?.rateLimitTier === 'string' && oauth.rateLimitTier.trim())
    )
    const refreshTokenHash = oauth?.refreshToken
      ? createHash('sha256').update(oauth.refreshToken).digest('hex')
      : undefined
    return {
      token: oauth?.accessToken || null,
      hasRefreshableCredentials: Boolean(oauth?.refreshToken),
      ...(hasSubscriptionRecord ? { hasSubscriptionRecord: true } : {}),
      ...(refreshTokenHash ? { refreshTokenHash } : {}),
      accessTokenExpiresAt: expiryMs(oauth?.expiresAt),
      refreshTokenExpiresAt: expiryMs(oauth?.refreshTokenExpiresAt),
      ...(planType ? { planType } : {}),
      source
    }
  } catch {
    return { ...emptyClaudeOAuthCredentialReadResult(), unavailable: true }
  }
}
// The tier only refines Max ("default_claude_max_20x" → "max_20x"); it never names a plan alone.
function readClaudePlanType(subscription: unknown, tier: unknown): string | undefined {
  const plan = typeof subscription === 'string' ? subscription.trim() : ''
  if (!plan) {
    return undefined
  }
  const multiplier = typeof tier === 'string' ? /(?:^|_)max_(\d+x)$/i.exec(tier.trim())?.[1] : null
  // Other values keep the spelling Claude Code wrote.
  return plan.toLowerCase() === 'max' && multiplier ? `max_${multiplier.toLowerCase()}` : plan
}
export function emptyClaudeOAuthCredentialReadResult(): ClaudeOAuthCredentialReadResult {
  return { token: null, hasRefreshableCredentials: false, source: 'none' }
}
export async function readClaudeCredentialsFromStrictKeychain(
  configDir: string | undefined,
  source: ClaudeOAuthCredentialSource,
  batchAliases?: boolean
): Promise<ClaudeOAuthCredentialReadResult> {
  try {
    const contents = await readActiveClaudeKeychainCredentialsStrict(configDir, batchAliases)
    return contents
      ? parseClaudeOAuthCredentialsJson(contents, source)
      : emptyClaudeOAuthCredentialReadResult()
  } catch {
    return {
      ...emptyClaudeOAuthCredentialReadResult(),
      unavailable: true,
      keychainUnavailable: true
    }
  }
}
async function readClaudeKeychainCredentials(
  options?: ClaudeOAuthCredentialReadOptions
): Promise<ClaudeOAuthCredentialReadResult> {
  if (!options?.keychainConfigDir) {
    return readClaudeCredentialsFromStrictKeychain(undefined, 'legacy-keychain')
  }
  const scoped = await readClaudeCredentialsFromStrictKeychain(
    options.keychainConfigDir,
    'scoped-keychain',
    options.forRenewalCheck
  )
  if (scoped.token || !options.unsuffixedKeychainFallback) {
    return scoped
  }
  const legacy = await readClaudeCredentialsFromStrictKeychain(undefined, 'legacy-keychain')
  // A readable token takes precedence over an unavailable keychain item.
  const candidates = [scoped, legacy]
  return (
    candidates.find((candidate) => candidate.token) ??
    candidates.find((candidate) => candidate.unavailable) ??
    candidates.find(
      (candidate) => candidate.hasRefreshableCredentials || candidate.hasSubscriptionRecord
    ) ??
    legacy
  )
}
async function readCredentialFile(
  options?: ClaudeOAuthCredentialReadOptions
): Promise<ClaudeOAuthCredentialReadResult> {
  const dir = options?.credentialsFileConfigDir ?? path.join(homedir(), '.claude')
  const file = path.join(dir, '.credentials.json')
  if (!options?.includeFileVersion) {
    return parseClaudeOAuthCredentialsJson(await readFile(file, 'utf8'), 'credentials-file')
  }
  // Read the version and contents from the same inode even during an atomic replacement.
  const handle = await open(file, 'r')
  try {
    const [raw, info] = await Promise.all([handle.readFile('utf8'), handle.stat()])
    return {
      ...parseClaudeOAuthCredentialsJson(raw, 'credentials-file'),
      fileVersion: `${info.ino}:${info.mtimeMs}:${info.ctimeMs}:${info.size}`
    }
  } finally {
    await handle.close()
  }
}

export async function readClaudeOAuthCredentials(
  options?: ClaudeOAuthCredentialReadOptions
): Promise<ClaudeOAuthCredentialReadResult> {
  const keychain =
    process.platform === 'darwin'
      ? await readClaudeKeychainCredentials(options)
      : emptyClaudeOAuthCredentialReadResult()
  const keychainExpired =
    keychain.accessTokenExpiresAt !== undefined && keychain.accessTokenExpiresAt <= Date.now()
  if (keychain.token && !keychainExpired) {
    return keychain
  }
  try {
    const file = await readCredentialFile(options)
    let result = file
    if (keychain.token) {
      const fileFresher =
        Boolean(file.token) &&
        file.accessTokenExpiresAt !== undefined &&
        file.accessTokenExpiresAt > (keychain.accessTokenExpiresAt ?? 0)
      if (!fileFresher) {
        result = keychain
      }
    } else if (
      !file.token &&
      (keychain.hasRefreshableCredentials || keychain.hasSubscriptionRecord || keychain.unavailable)
    ) {
      // A file with no token must not hide a refreshable, subscription, or unreadable Keychain login.
      result = keychain
    }
    // A fallback can answer this check while a failed read still needs retrying next time.
    if (options?.forRenewalCheck && (keychain.unavailable || file.unavailable)) {
      return { ...result, unavailable: true }
    }
    return result
  } catch (error) {
    if (keychain.token && !options?.forRenewalCheck) {
      return keychain
    }
    return isDefinitiveAbsence(error) ? keychain : { ...keychain, unavailable: true }
  }
}
export function resolveClaudeOAuthCredentialReadOptions(
  authPreparation?: ClaudeRuntimeAuthPreparation
): ClaudeOAuthCredentialReadOptions | undefined {
  if (!authPreparation) {
    return undefined
  }
  const accountDir = authPreparation.envPatch.CLAUDE_CONFIG_DIR
  return {
    credentialsFileConfigDir: authPreparation.configDir,
    // Claude keys System Default items by the user config folder resolved from the login environment.
    keychainConfigDir:
      accountDir ??
      getClaudeProfileRouter()?.userConfigDir() ??
      readUserClaudeConfigDir(process.env),
    // An unsuffixed lookup is exclusively System default, never a fallback from an account.
    unsuffixedKeychainFallback: !accountDir
  }
}
