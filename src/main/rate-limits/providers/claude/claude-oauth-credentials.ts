import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { waitForClaudeKeychainRead } from '../../../claude-accounts/runtime-auth/keychain-approval-reads'
import { readActiveClaudeKeychainCredentialsStrict } from '../../../claude-accounts/runtime-auth/keychain'
import {
  readClaudeWindowsEntry,
  type ClaudeWindowsLoginLocation
} from '../../../claude-accounts/runtime-auth/claude-windows-credentials'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import { readUserClaudeConfigDir } from '../../../claude-accounts/profiles/claude-profile-paths'

export type ClaudeOAuthCredentialSource =
  | 'scoped-keychain'
  | 'legacy-keychain'
  | 'credentials-file'
  | 'windows-credential-manager'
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
  /** A login may exist where it could not be read, so a helper run could renew it unseen. */
  renewalUnknown?: boolean
}
type ClaudeOAuthCredentialReadOptions = ClaudeWindowsLoginLocation & {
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
      .optional(),
    // A malformed MCP entry must never hide the Claude login itself.
    mcpOAuth: z
      .record(
        z.string(),
        z
          .object({
            serverName: z.string(),
            serverUrl: z.string(),
            accessToken: z.string().optional(),
            refreshToken: z.string().optional(),
            expiresAt: z.unknown().optional()
          })
          .nullable()
          .catch(null)
      )
      .optional()
      .catch(undefined)
  })
)
// Claude Code treats an MCP server as signed in only while it holds an access or refresh token.
function readMcpOAuthServers(
  mcpOAuth: z.infer<typeof schema>['mcpOAuth']
): readonly ClaudeMcpOAuthEntry[] | undefined {
  const servers = Object.values(mcpOAuth ?? {}).flatMap((entry) =>
    entry && (entry.accessToken || entry.refreshToken)
      ? [
          {
            name: entry.serverName,
            url: entry.serverUrl,
            ...(entry.refreshToken ? { hasRefreshToken: true } : {}),
            ...(typeof entry.expiresAt === 'number' ? { expiresAt: entry.expiresAt } : {})
          }
        ]
      : []
  )
  return servers.length > 0 ? servers : undefined
}
export function parseClaudeOAuthCredentialsJson(
  raw: string,
  source: ClaudeOAuthCredentialSource
): ClaudeOAuthCredentialReadResult {
  try {
    const parsed = schema.parse(parseJsonWithoutByteOrderMark(raw))
    const oauth = parsed.claudeAiOauth
    const mcpOAuthServers = readMcpOAuthServers(parsed.mcpOAuth)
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
const keychainUnavailable = (): ClaudeOAuthCredentialReadResult => ({
  ...emptyClaudeOAuthCredentialReadResult(),
  unavailable: true,
  keychainUnavailable: true
})
async function readClaudeCredentialsFromStrictKeychain(
  configDir: string | undefined,
  source: ClaudeOAuthCredentialSource,
  signal: AbortSignal,
  renewalDir?: string
): Promise<ClaudeOAuthCredentialReadResult> {
  try {
    const contents = await readActiveClaudeKeychainCredentialsStrict(configDir, signal, renewalDir)
    return contents
      ? parseClaudeOAuthCredentialsJson(contents, source)
      : emptyClaudeOAuthCredentialReadResult()
  } catch {
    return keychainUnavailable()
  }
}
async function readClaudeKeychainCredentials(
  signal: AbortSignal,
  options?: ClaudeOAuthCredentialReadOptions
): Promise<ClaudeOAuthCredentialReadResult> {
  if (!options?.keychainConfigDir) {
    return readClaudeCredentialsFromStrictKeychain(undefined, 'legacy-keychain', signal)
  }
  const scoped = await readClaudeCredentialsFromStrictKeychain(
    options.keychainConfigDir,
    'scoped-keychain',
    signal,
    options.forRenewalCheck ? options.credentialsFileConfigDir : undefined
  )
  if (scoped.token || !options.unsuffixedKeychainFallback) {
    return scoped
  }
  const legacy = await readClaudeCredentialsFromStrictKeychain(undefined, 'legacy-keychain', signal)
  // A readable token takes precedence over an unavailable keychain item.
  const candidates = [scoped, legacy]
  const found =
    candidates.find((candidate) => candidate.token) ??
    candidates.find((candidate) => candidate.unavailable) ??
    candidates.find(
      (candidate) => candidate.hasRefreshableCredentials || candidate.hasSubscriptionRecord
    ) ??
    legacy
  return options.forRenewalCheck && scoped.unavailable ? { ...found, unavailable: true } : found
}
async function readClaudeCredentialsFile(
  options: ClaudeOAuthCredentialReadOptions | undefined,
  signal: AbortSignal | undefined
): Promise<ClaudeOAuthCredentialReadResult> {
  return parseClaudeOAuthCredentialsJson(
    await readFile(
      path.join(
        options?.credentialsFileConfigDir ?? path.join(homedir(), '.claude'),
        '.credentials.json'
      ),
      { encoding: 'utf8', signal }
    ),
    'credentials-file'
  )
}
/** The login where Claude looks for it on Windows; undefined while Claude keeps it in the file only. */
export async function readClaudeWindowsCredentials(
  options?: ClaudeOAuthCredentialReadOptions,
  signal?: AbortSignal
): Promise<ClaudeOAuthCredentialReadResult | undefined> {
  const none = emptyClaudeOAuthCredentialReadResult()
  let entry = await readClaudeWindowsEntry(options)
  if (entry.kind === 'off' || entry.kind === 'refused') {
    return undefined
  }
  let file = none
  if (entry.kind !== 'found' && entry.kind !== 'unreadable') {
    file = await readClaudeCredentialsFile(options, signal).catch((error) =>
      isDefinitiveAbsence(error) ? none : { ...none, unavailable: true }
    )
    if (entry.kind === 'none' && file.source === 'none') {
      // Claude removes the file only after it saved the entry.
      entry = await readClaudeWindowsEntry(options)
    }
  }
  if (entry.kind === 'found') {
    const login = parseClaudeOAuthCredentialsJson(entry.contents, 'windows-credential-manager')
    return login.unavailable ? { ...login, renewalUnknown: true } : login
  }
  if (entry.kind === 'none' || entry.kind === 'off' || entry.kind === 'refused') {
    return file
  }
  const holdsLogin = Boolean(file.token || file.hasRefreshableCredentials)
  return {
    ...file,
    unavailable: true,
    ...(holdsLogin ? {} : { renewalUnknown: true })
  }
}
export async function readClaudeOAuthCredentials(
  options?: ClaudeOAuthCredentialReadOptions,
  signal?: AbortSignal
): Promise<ClaudeOAuthCredentialReadResult> {
  if (process.platform === 'win32') {
    const stored = await readClaudeWindowsCredentials(options, signal)
    if (stored) {
      return stored
    }
  }
  const keychain =
    process.platform === 'darwin'
      ? await waitForClaudeKeychainRead((signal) =>
          readClaudeKeychainCredentials(signal, options)
        ).catch(keychainUnavailable)
      : emptyClaudeOAuthCredentialReadResult()
  const keychainExpired =
    keychain.accessTokenExpiresAt !== undefined && keychain.accessTokenExpiresAt <= Date.now()
  if (keychain.token && !keychainExpired) {
    return keychain
  }
  try {
    const file = await readClaudeCredentialsFile(options, signal)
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
