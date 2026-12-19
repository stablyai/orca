import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { readActiveClaudeKeychainCredentialsStrict } from '../../../claude-accounts/runtime-auth/keychain'

export type ClaudeOAuthCredentialSource =
  | 'scoped-keychain'
  | 'legacy-keychain'
  | 'credentials-file'
  | 'none'
export type ClaudeOAuthCredentialReadResult = {
  token: string | null
  hasRefreshableCredentials: boolean
  /** True when claudeAiOauth retains subscription metadata even after tokens were cleared. */
  hasSubscriptionRecord?: boolean
  /** SHA-256 hex digest of refreshToken for copied-login detection without retaining raw secrets. */
  refreshTokenHash?: string
  /** Epoch ms Claude Code stored for the access token; never decides validity alone. */
  accessTokenExpiresAt?: number
  /** Epoch ms; Claude Code 2.1.x records it beside the refresh token. */
  refreshTokenExpiresAt?: number
  /** Last plan Claude Code wrote beside this token, e.g. "pro" or "max_20x"; not live billing. */
  planType?: string
  source: ClaudeOAuthCredentialSource
  keychainUnavailable?: boolean
  unavailable?: boolean
}
export type ClaudeOAuthCredentialReadOptions = {
  credentialsFileConfigDir?: string
  keychainConfigDir?: string
  forRenewalCheck?: boolean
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
    // Stored expiresAt never decides validity alone; it only gates the rejected-token hold.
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
  noninteractive?: boolean
): Promise<ClaudeOAuthCredentialReadResult> {
  try {
    const contents = await readActiveClaudeKeychainCredentialsStrict(configDir, noninteractive)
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
    return readClaudeCredentialsFromStrictKeychain(
      undefined,
      'legacy-keychain',
      options?.forRenewalCheck
    )
  }
  const scoped = await readClaudeCredentialsFromStrictKeychain(
    options.keychainConfigDir,
    'scoped-keychain',
    options.forRenewalCheck
  )
  if (scoped.token || !options.unsuffixedKeychainFallback) {
    return scoped
  }
  const legacy = await readClaudeCredentialsFromStrictKeychain(
    undefined,
    'legacy-keychain',
    options.forRenewalCheck
  )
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
export async function readClaudeOAuthCredentials(
  options?: ClaudeOAuthCredentialReadOptions
): Promise<ClaudeOAuthCredentialReadResult> {
  const keychain =
    process.platform === 'darwin'
      ? await readClaudeKeychainCredentials(options)
      : emptyClaudeOAuthCredentialReadResult()
  if (options?.forRenewalCheck && (keychain.unavailable || keychain.source !== 'none')) {
    return keychain
  }
  const keychainExpired =
    keychain.accessTokenExpiresAt !== undefined && keychain.accessTokenExpiresAt <= Date.now()
  if (keychain.token && !keychainExpired) {
    return keychain
  }
  try {
    const file = parseClaudeOAuthCredentialsJson(
      await readFile(
        path.join(
          options?.credentialsFileConfigDir ?? path.join(homedir(), '.claude'),
          '.credentials.json'
        ),
        'utf8'
      ),
      'credentials-file'
    )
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
    return result
  } catch (error) {
    if (keychain.token) {
      return keychain
    }
    return isDefinitiveAbsence(error) ? keychain : { ...keychain, unavailable: true }
  }
}
