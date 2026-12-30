import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { isPlainRecord } from '#shared/validation/plain-record'
import { readActiveClaudeKeychainCredentialsStrict } from '../../../claude-accounts/runtime-auth/keychain'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import { readUserClaudeConfigDir } from '../../../claude-accounts/profiles/claude-profile-paths'

export type ClaudeOAuthCredentialSource =
  | 'scoped-keychain'
  | 'legacy-keychain'
  | 'credentials-file'
  | 'none'
/** Non-secret identity of an MCP server Claude Code holds OAuth tokens for. */
export type ClaudeMcpOAuthEntry = {
  readonly name: string
  readonly url: string
  readonly hasRefreshToken?: boolean
  /** Epoch ms Claude Code stored for the server's access token. */
  readonly expiresAt?: number
}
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
  mcpOAuthServers?: readonly ClaudeMcpOAuthEntry[]
  source: ClaudeOAuthCredentialSource
  keychainUnavailable?: boolean
  unavailable?: boolean
}
type ClaudeOAuthCredentialReadOptions = {
  credentialsFileConfigDir?: string
  keychainConfigDir?: string
  forRenewalCheck?: boolean
  /** System Default only: a managed profile never reads another login's item. */
  unsuffixedKeychainFallback?: boolean
}
type ParsedClaudeAiOAuth = {
  accessToken?: string
  expiresAt?: unknown
  refreshToken?: string
  refreshTokenExpiresAt?: unknown
  subscriptionType?: unknown
  rateLimitTier?: unknown
}

function readOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string') {
    throw new TypeError(`Expected string for ${field}`)
  }
  return value
}

function parseClaudeAiOAuth(raw: unknown): ParsedClaudeAiOAuth | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (!isPlainRecord(raw)) {
    throw new TypeError('Expected object for claudeAiOauth')
  }
  return {
    accessToken: readOptionalString(raw.accessToken, 'claudeAiOauth.accessToken'),
    expiresAt: raw.expiresAt,
    refreshToken: readOptionalString(raw.refreshToken, 'claudeAiOauth.refreshToken'),
    refreshTokenExpiresAt: raw.refreshTokenExpiresAt,
    subscriptionType: raw.subscriptionType,
    rateLimitTier: raw.rateLimitTier
  }
}

// Claude Code treats an MCP server as signed in only while it holds an access or refresh token.
// A malformed MCP entry must never hide the Claude login itself.
function readMcpOAuthServers(rawMcpOAuth: unknown): readonly ClaudeMcpOAuthEntry[] | undefined {
  if (!isPlainRecord(rawMcpOAuth)) {
    return undefined
  }
  const servers: ClaudeMcpOAuthEntry[] = []
  for (const entry of Object.values(rawMcpOAuth)) {
    if (!isPlainRecord(entry)) {
      continue
    }
    if (typeof entry.serverName !== 'string' || typeof entry.serverUrl !== 'string') {
      continue
    }
    if (
      (entry.accessToken !== undefined && typeof entry.accessToken !== 'string') ||
      (entry.refreshToken !== undefined && typeof entry.refreshToken !== 'string')
    ) {
      continue
    }
    if (!entry.accessToken && !entry.refreshToken) {
      continue
    }
    servers.push({
      name: entry.serverName,
      url: entry.serverUrl,
      ...(entry.refreshToken ? { hasRefreshToken: true } : {}),
      ...(typeof entry.expiresAt === 'number' ? { expiresAt: entry.expiresAt } : {})
    })
  }
  return servers.length > 0 ? servers : undefined
}

export function parseClaudeOAuthCredentialsJson(
  raw: string,
  source: ClaudeOAuthCredentialSource
): ClaudeOAuthCredentialReadResult {
  try {
    const document: unknown = parseJsonWithoutByteOrderMark(raw)
    if (!isPlainRecord(document)) {
      throw new TypeError('Expected JSON object')
    }
    const oauth = parseClaudeAiOAuth(document.claudeAiOauth)
    const mcpOAuthServers = readMcpOAuthServers(document.mcpOAuth)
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
      ...(typeof oauth?.expiresAt === 'number' ? { accessTokenExpiresAt: oauth.expiresAt } : {}),
      ...(typeof oauth?.refreshTokenExpiresAt === 'number'
        ? { refreshTokenExpiresAt: oauth.refreshTokenExpiresAt }
        : {}),
      ...(planType ? { planType } : {}),
      ...(mcpOAuthServers ? { mcpOAuthServers } : {}),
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
  renewalDir?: string
): Promise<ClaudeOAuthCredentialReadResult> {
  try {
    const contents = await readActiveClaudeKeychainCredentialsStrict(configDir, renewalDir)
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
    options.forRenewalCheck ? options.credentialsFileConfigDir : undefined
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
export async function readClaudeOAuthCredentials(
  options?: ClaudeOAuthCredentialReadOptions,
  signal?: AbortSignal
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
    const file = parseClaudeOAuthCredentialsJson(
      await readFile(
        path.join(
          options?.credentialsFileConfigDir ?? path.join(homedir(), '.claude'),
          '.credentials.json'
        ),
        { encoding: 'utf8', signal }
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
    if (result === file && keychain.source !== 'none') {
      // Claude Code reads mcpOAuth only from its Keychain item whenever one exists.
      result = { ...file, mcpOAuthServers: keychain.mcpOAuthServers }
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
  authPreparation: ClaudeRuntimeAuthPreparation | undefined,
  userConfigDir: () => string | undefined
): ClaudeOAuthCredentialReadOptions | undefined {
  if (!authPreparation) {
    return undefined
  }
  const accountDir = authPreparation.envPatch.CLAUDE_CONFIG_DIR
  return {
    credentialsFileConfigDir: authPreparation.configDir,
    // Claude keys System Default items by the user config folder resolved from the login environment.
    keychainConfigDir: accountDir ?? userConfigDir() ?? readUserClaudeConfigDir(process.env),
    // An unsuffixed lookup is exclusively System default, never a fallback from an account.
    unsuffixedKeychainFallback: !accountDir
  }
}
