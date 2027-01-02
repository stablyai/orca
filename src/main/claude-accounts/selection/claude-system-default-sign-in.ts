import { hasClaudeSecureStorageOverride } from '../runtime-auth/environment'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ClaudeRateLimitAccountsState,
  ClaudeSystemDefaultSignInIssue
} from '#shared/agent-accounts/managed-account-types'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { claudeManagedSettingsFile } from '../../claude/configuration/claude-managed-settings-file'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import { agentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { claudeUsesNonSubscriptionAuth } from '../../rate-limits/providers/claude/claude-non-subscription-auth'
import { readClaudeSettingsFile } from '../../rate-limits/providers/claude/claude-settings-proxy'
import {
  parseClaudeOAuthCredentialsJson,
  readClaudeWindowsCredentials,
  type ClaudeOAuthCredentialReadResult
} from '../../rate-limits/providers/claude/claude-oauth-credentials'
import { resolveLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import { readUserClaudeConfigDir } from '../profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../profiles/routing/claude-profile-installed-router'
import { claudeStateFileAsync } from '../sign-in/claude-account-folder'
import { withClaudeConfigDirFields } from './claude-account-config-dir'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

const CACHE_LIMIT = 16
const parsedCredentialsCache = new Map<
  string,
  { signature: string; result: ClaudeOAuthCredentialReadResult }
>()
const nonSubscriptionAuthCache = new Map<string, { key: string; value: boolean }>()

function setBounded<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.delete(key)
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) {
      cache.delete(oldest)
    }
  }
  cache.set(key, value)
}

async function optionalStatSignature(filePath: string): Promise<string> {
  try {
    return fileStatSignature(await stat(filePath, { bigint: true }))
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'absent' : 'error'
  }
}

function readEnvValue(
  env: Readonly<Record<string, unknown>> | null | undefined,
  name: string,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (!env) {
    return undefined
  }
  if (platform !== 'win32') {
    const value = env[name]
    return typeof value === 'string' ? value : undefined
  }
  const target = name.toUpperCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === target) {
      return typeof value === 'string' ? value : undefined
    }
  }
  return undefined
}

function authEnvSignature(
  processEnv: NodeJS.ProcessEnv,
  shellEnv: NodeJS.ProcessEnv | null
): string {
  const parts: string[] = []
  for (const name of CLAUDE_NON_SUBSCRIPTION_ENV) {
    parts.push(
      `${name}=${readEnvValue(processEnv, name) ?? ''}|${readEnvValue(shellEnv, name) ?? ''}`
    )
  }
  return parts.join('\0')
}

async function readCachedCredentialsFile(
  credentialsPath: string,
  signature: string
): Promise<ClaudeOAuthCredentialReadResult | null> {
  const cached = parsedCredentialsCache.get(credentialsPath)
  if (cached?.signature === signature) {
    return cached.result
  }
  let raw: string
  try {
    raw = await readFile(credentialsPath, 'utf8')
  } catch {
    return null
  }
  const result = parseClaudeOAuthCredentialsJson(raw, 'credentials-file')
  if (result.unavailable) {
    return null
  }
  setBounded(parsedCredentialsCache, credentialsPath, { signature, result })
  return result
}

const cachedLoginEnv = () => resolveLoginShellEnvironment({ cachedOnly: true }).catch(() => null)

const systemConfigDir = () =>
  getClaudeProfileRouter()?.userConfigDir() ?? readUserClaudeConfigDir(process.env)

async function defaultIsNonSubscriptionAuth(configDir: string): Promise<boolean> {
  const loginEnv = await cachedLoginEnv()
  if (
    readEnvValue(loginEnv, 'CLAUDE_CODE_OAUTH_TOKEN')?.trim() ||
    readEnvValue(process.env, 'CLAUDE_CODE_OAUTH_TOKEN')?.trim()
  ) {
    return true
  }
  // Match claudeUsesNonSubscriptionAuth: resolve global config from CLAUDE_CONFIG_DIR, not ~/.claude.
  const stateFile = await claudeStateFileAsync(systemConfigDir())
  const [userSig, managedSig, stateSig] = await Promise.all([
    optionalStatSignature(join(configDir, 'settings.json')),
    optionalStatSignature(claudeManagedSettingsFile()),
    optionalStatSignature(stateFile)
  ])
  const cacheKey = `${userSig}\0${managedSig}\0${stateSig}\0${authEnvSignature(process.env, loginEnv)}`
  const cached = nonSubscriptionAuthCache.get(configDir)
  if (cached?.key === cacheKey) {
    return cached.value
  }
  const value =
    (await hasSettingsOAuthToken(configDir)) || (await claudeUsesNonSubscriptionAuth(configDir))
  if (userSig !== 'error' && managedSig !== 'error' && stateSig !== 'error') {
    setBounded(nonSubscriptionAuthCache, configDir, { key: cacheKey, value })
  }
  return value
}

async function hasSettingsOAuthToken(configDir: string): Promise<boolean> {
  const [user, managed] = await Promise.all([
    readClaudeSettingsFile(join(configDir, 'settings.json')),
    readClaudeSettingsFile(claudeManagedSettingsFile())
  ])
  return [user.env, managed.env].some((env) => {
    const token = readEnvValue(env, 'CLAUDE_CODE_OAUTH_TOKEN')
    return token !== undefined && token.trim() !== ''
  })
}

async function defaultHasSecureStorageOverride(): Promise<boolean> {
  const loginEnv = await cachedLoginEnv()
  return hasClaudeSecureStorageOverride(loginEnv) || hasClaudeSecureStorageOverride(process.env)
}

export type ClaudeSystemDefaultSignInCheckDeps = {
  platform?: NodeJS.Platform
  now?: () => number
  catalogNotSignedInAt?: (activeOnly: boolean) => number | null
  isNonSubscriptionAuth?: (configDir: string) => Promise<boolean>
  hasSecureStorageOverride?: () => Promise<boolean>
}

/** Non-blocking check for an unusable host System default Claude login without touching macOS Keychain or refreshing tokens. */
export async function readClaudeSystemDefaultSignInIssue(
  configDir: string,
  systemDefaultEmail: string | undefined,
  deps: ClaudeSystemDefaultSignInCheckDeps = {}
): Promise<ClaudeSystemDefaultSignInIssue | undefined> {
  const platform = deps.platform ?? process.platform
  const now = deps.now ?? Date.now
  const catalogNotSignedInAt =
    deps.catalogNotSignedInAt ??
    ((activeOnly: boolean) =>
      agentModelCatalogStore.failures.latestNotSignedInAt('claude', 'system', activeOnly))
  const isNonSubscriptionAuth = deps.isNonSubscriptionAuth ?? defaultIsNonSubscriptionAuth
  const hasSecureStorageOverride = deps.hasSecureStorageOverride ?? defaultHasSecureStorageOverride
  const credentialsPath = join(configDir, '.credentials.json')

  if (platform === 'darwin') {
    // macOS Keychain outranks .credentials.json; rely on a recent CLI verdict instead of spawning security.
    const failedAt = catalogNotSignedInAt(true)
    if (failedAt === null || (await isNonSubscriptionAuth(configDir))) {
      return undefined
    }
    return systemDefaultEmail ? 'expired' : 'missing'
  }

  if (await hasSecureStorageOverride()) {
    return undefined
  }

  const stored =
    platform === 'win32'
      ? await readClaudeWindowsCredentials({
          credentialsFileConfigDir: configDir,
          keychainConfigDir: systemConfigDir(),
          launchEnv: cachedLoginEnv
        })
      : undefined
  if (stored?.unavailable) {
    return undefined
  }
  let creds: ClaudeOAuthCredentialReadResult | null
  let changedAtMs = Infinity
  if (stored?.source === 'windows-credential-manager') {
    creds = stored
  } else {
    let stats
    try {
      stats = await stat(credentialsPath, { bigint: true })
    } catch (error) {
      parsedCredentialsCache.delete(credentialsPath)
      if (!isDefinitiveAbsence(error) || (await isNonSubscriptionAuth(configDir))) {
        return undefined
      }
      return systemDefaultEmail ? 'expired' : 'missing'
    }
    creds = await readCachedCredentialsFile(credentialsPath, fileStatSignature(stats))
    changedAtMs = Number(stats.mtimeNs / 1_000_000n)
  }
  if (!creds) {
    return undefined
  }
  const nowMs = now()
  const accessExpired =
    !creds.token ||
    (creds.accessTokenExpiresAt !== undefined && creds.accessTokenExpiresAt <= nowMs)
  const refreshExpired =
    !creds.hasRefreshableCredentials ||
    (creds.refreshTokenExpiresAt !== undefined && creds.refreshTokenExpiresAt <= nowMs)
  if (accessExpired && refreshExpired) {
    if (await isNonSubscriptionAuth(configDir)) {
      return undefined
    }
    return systemDefaultEmail ||
      creds.token ||
      creds.hasRefreshableCredentials ||
      creds.hasSubscriptionRecord
      ? 'expired'
      : 'missing'
  }
  // A catalog notSignedIn holds only while the credential file has not been rewritten since the failure.
  // A Credential Manager entry has no such time, so it never counts as unchanged.
  const failedAt = catalogNotSignedInAt(false)
  if (failedAt !== null && changedAtMs <= failedAt) {
    if (await isNonSubscriptionAuth(configDir)) {
      return undefined
    }
    return 'expired'
  }
  return undefined
}

/** Attach `systemDefaultNeedsSignIn` when System default is the active host Claude lane, or has no login. */
export async function withClaudeSystemDefaultSignInStatus(
  state: ClaudeRateLimitAccountsState,
  systemDefaultHome: () => string
): Promise<ClaudeRateLimitAccountsState> {
  state = await withClaudeConfigDirFields(state)
  const inUse = state.activeAccountId === null
  if (!inUse && state.systemDefaultEmail) {
    return state
  }
  try {
    const issue = await readClaudeSystemDefaultSignInIssue(
      systemDefaultHome(),
      state.systemDefaultEmail
    )
    return issue && (inUse || issue === 'missing')
      ? ({ ...state, systemDefaultNeedsSignIn: issue } satisfies AddedReplyField<
          ClaudeRateLimitAccountsState,
          'systemDefaultNeedsSignIn'
        >)
      : state
  } catch {
    return state
  }
}
