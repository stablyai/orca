import { hasClaudeSecureStorageOverride } from '../../../claude-accounts/runtime-auth/environment'
import type { ClaudeOverridingCredential } from '../../../claude-accounts/runtime-auth/claude-account-override'
import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import {
  claudeCustomHeadersCarryCredential,
  claudeInitializationAuthError,
  claudeNoLoginStartFailure,
  claudeSendsCustomAuthHeader,
  readClaudeFrameString,
  type ClaudeInitObservation
} from './claude-structured-init-proof'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

export type ClaudeExternalAuthFlag =
  | 'customBaseUrl'
  | 'customAuthHeader'
  | 'apiKeyEnv'
  | 'authTokenEnv'
  | 'oauthTokenEnv'
  | 'bedrockEnv'
  | 'vertexEnv'
  | 'foundryEnv'
  | 'mantleEnv'
  | 'anthropicAwsEnv'
  | 'anthropicGoogleCloudEnv'
  | 'gatewayEnv'

export type ClaudeLaunchExternalAuth = Partial<Record<ClaudeExternalAuthFlag, boolean>>
export type ClaudeExternalAuthSettingsSnapshot = ClaudeLaunchExternalAuth

const hasNonEmptyString = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0
const isTruthyEnvFlag = (v: unknown): boolean =>
  typeof v === 'string' && ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase())

/** Whether ANTHROPIC_BASE_URL points anywhere other than default https://api.anthropic.com. */
export function isCustomAnthropicBaseUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) {
    return false
  }
  try {
    const url = new URL(value.trim())
    return !(
      url.protocol === 'https:' &&
      url.hostname.toLowerCase() === 'api.anthropic.com' &&
      (url.port === '' || url.port === '443') &&
      (url.pathname === '/' || url.pathname === '')
    )
  } catch {
    return true
  }
}

const EXTERNAL_AUTH_ENV_RULES: ReadonlyMap<
  string,
  [keyof ClaudeLaunchExternalAuth, (value: unknown) => boolean]
> = new Map([
  ['ANTHROPIC_BASE_URL', ['customBaseUrl', isCustomAnthropicBaseUrl]],
  ['ANTHROPIC_CUSTOM_HEADERS', ['customAuthHeader', claudeCustomHeadersCarryCredential]],
  ['ANTHROPIC_API_KEY', ['apiKeyEnv', hasNonEmptyString]],
  ['ANTHROPIC_AUTH_TOKEN', ['authTokenEnv', hasNonEmptyString]],
  ['CLAUDE_CODE_OAUTH_TOKEN', ['oauthTokenEnv', hasNonEmptyString]],
  ['CLAUDE_CODE_USE_BEDROCK', ['bedrockEnv', isTruthyEnvFlag]],
  ['CLAUDE_CODE_USE_VERTEX', ['vertexEnv', isTruthyEnvFlag]],
  ['CLAUDE_CODE_USE_FOUNDRY', ['foundryEnv', isTruthyEnvFlag]],
  ['CLAUDE_CODE_USE_MANTLE', ['mantleEnv', isTruthyEnvFlag]],
  ['CLAUDE_CODE_USE_ANTHROPIC_AWS', ['anthropicAwsEnv', isTruthyEnvFlag]],
  ['CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', ['anthropicGoogleCloudEnv', isTruthyEnvFlag]],
  ['CLAUDE_CODE_USE_GATEWAY', ['gatewayEnv', isTruthyEnvFlag]]
])

/** Snapshot non-secret external-auth facts from launch env in a single pass so no secrets are kept. */
export function claudeLaunchExternalAuth(
  env: Readonly<Record<string, string | undefined>> | undefined,
  platform: NodeJS.Platform = process.platform
): ClaudeLaunchExternalAuth {
  const result: ClaudeLaunchExternalAuth = {}
  const caseInsensitive = platform === 'win32'
  for (const [rawKey, value] of Object.entries(env ?? {})) {
    const rule = EXTERNAL_AUTH_ENV_RULES.get(caseInsensitive ? rawKey.toUpperCase() : rawKey)
    if (rule) {
      result[rule[0]] = rule[1](value)
    }
  }
  return result
}

export function claudeSettingsExternalAuthSnapshot(
  settings: unknown
): ClaudeExternalAuthSettingsSnapshot | null {
  if (!isPlainRecord(settings)) {
    return null
  }
  const settingsEnv =
    isPlainRecord(settings.effective) && isPlainRecord(settings.effective.env)
      ? settings.effective.env
      : null
  const snapshot: ClaudeExternalAuthSettingsSnapshot = {}
  for (const [envKey, [flag, test]] of EXTERNAL_AUTH_ENV_RULES) {
    const raw = settingsEnv?.[envKey]
    if (raw !== undefined && raw !== null) {
      snapshot[flag] = test(raw)
    }
  }
  return snapshot
}

type ClaudeExternalAuthFacts = {
  launch?: ClaudeLaunchExternalAuth
  initialization?: unknown
  settings?: unknown
  settingsSnapshot?: ClaudeExternalAuthSettingsSnapshot | null
}

/** Settings env outranks the launch env. */
function claudeExternalAuthFlags(
  input: ClaudeExternalAuthFacts
): (key: ClaudeExternalAuthFlag) => boolean {
  const snapshot =
    (input.settings !== undefined ? claudeSettingsExternalAuthSnapshot(input.settings) : null) ??
    input.settingsSnapshot ??
    undefined
  return (key) => snapshot?.[key] ?? input.launch?.[key] ?? false
}

function claudeReportedAccount(initialization: unknown): Record<string, unknown> | null {
  return isPlainRecord(initialization) && isPlainRecord(initialization.account)
    ? initialization.account
    : null
}

/** Whether Claude's requests go to a custom endpoint or third-party provider. */
export function claudeRoutesElsewhere(input: ClaudeExternalAuthFacts): boolean {
  const flag = claudeExternalAuthFlags(input)
  const account = claudeReportedAccount(input.initialization)
  const apiProvider = account ? readClaudeFrameString(account, 'apiProvider') : null
  return (
    (apiProvider !== null
      ? apiProvider !== 'firstParty'
      : flag('bedrockEnv') ||
        flag('vertexEnv') ||
        flag('foundryEnv') ||
        flag('mantleEnv') ||
        flag('anthropicAwsEnv') ||
        flag('anthropicGoogleCloudEnv') ||
        flag('gatewayEnv')) || flag('customBaseUrl')
  )
}

/** The environment credential Claude reports it signed in with; a version that names none is null. */
export function claudeReportedEnvCredential(
  initialization: unknown,
  init: ClaudeInitObservation | null
): ClaudeOverridingCredential | null {
  const account = claudeReportedAccount(initialization)
  const tokenSource = account ? readClaudeFrameString(account, 'tokenSource') : null
  if (tokenSource === 'ANTHROPIC_AUTH_TOKEN' || tokenSource === 'CLAUDE_CODE_OAUTH_TOKEN') {
    return tokenSource
  }
  const apiKeySource =
    (account ? readClaudeFrameString(account, 'apiKeySource') : null) ??
    (init ? readClaudeFrameString(init.message, 'apiKeySource') : null)
  return apiKeySource === 'ANTHROPIC_API_KEY' ? apiKeySource : null
}

/** Whether Claude authenticates via a custom endpoint, third-party provider, or external
 *  credential where first-party `claude auth login` does not apply. */
export function claudeUsesExternalAuth(
  input: ClaudeExternalAuthFacts & { init?: ClaudeInitObservation | null }
): boolean {
  const flag = claudeExternalAuthFlags(input)
  const account = claudeReportedAccount(input.initialization)
  if (claudeRoutesElsewhere(input) || flag('customAuthHeader')) {
    return true
  }
  // Resolved CLI token/API-key sources outrank raw launch env (e.g. a stripped rejected API key).
  const tokenSource = account ? readClaudeFrameString(account, 'tokenSource') : null
  if (
    tokenSource !== null
      ? tokenSource === 'ANTHROPIC_AUTH_TOKEN' || tokenSource === 'CLAUDE_CODE_OAUTH_TOKEN'
      : flag('authTokenEnv') || flag('oauthTokenEnv')
  ) {
    return true
  }
  const apiKeySource =
    (account ? readClaudeFrameString(account, 'apiKeySource') : null) ??
    (input.init ? readClaudeFrameString(input.init.message, 'apiKeySource') : null)
  return apiKeySource !== null
    ? apiKeySource === 'ANTHROPIC_API_KEY' || apiKeySource === 'apiKeyHelper'
    : flag('apiKeyEnv')
}

// Account proof must also exclude alternate logins that still support ordinary sign-in.
export function claudeAccountAuthOverridden(env: Record<string, string>): boolean {
  return (
    hasClaudeSecureStorageOverride(env) ||
    Object.values(claudeLaunchExternalAuth(env)).some(Boolean)
  )
}

export function claudeStartupAccountOverridden(
  initialization: unknown,
  settings: unknown,
  init: ClaudeInitObservation | null
): boolean {
  if (
    !isPlainRecord(initialization) ||
    !isPlainRecord(initialization.account) ||
    !isPlainRecord(settings) ||
    !isPlainRecord(settings.effective)
  ) {
    return true
  }
  const { apiKeyHelper, env } = settings.effective
  return (
    claudeUsesExternalAuth({ initialization, settings, init }) ||
    initialization.account.tokenSource === 'none' ||
    hasNonEmptyString(apiKeyHelper) ||
    (isPlainRecord(env) &&
      claudeAccountAuthOverridden(
        Object.fromEntries(
          Object.entries(env).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string'
          )
        )
      ))
  )
}

export function syncClaudeExternalAuth(
  session: {
    usesExternalAuth?: boolean
    initialization: { launchExternalAuth?: ClaudeLaunchExternalAuth }
  },
  facts: {
    initialization: unknown
    init: ClaudeInitObservation | null
    initProof?: { seen: () => ClaudeInitObservation | null }
    settingsAuthSnapshot?: ClaudeExternalAuthSettingsSnapshot | null
  },
  settings?: unknown
): void {
  if (settings === null) {
    return
  }
  let init = facts.init
  if (facts.initProof) {
    try {
      init = facts.initProof.seen() ?? init
    } catch {
      // Keep the init already observed if proof later errored.
    }
  }
  session.usesExternalAuth = claudeUsesExternalAuth({
    launch: session.initialization.launchExternalAuth,
    initialization: facts.initialization,
    init,
    settings,
    settingsSnapshot: facts.settingsAuthSnapshot
  })
}

export async function verifyClaudeStartupAuth(input: {
  result: unknown
  account?: AgentSessionAccountKind
  launchSendsCustomAuthHeader: boolean
  readSettings: () => Promise<unknown>
}): Promise<ClaudeExternalAuthSettingsSnapshot | null | undefined> {
  const authError = claudeInitializationAuthError(input.result, input.account)
  if (!authError) {
    return undefined
  }
  const settings = await input.readSettings()
  if (!claudeSendsCustomAuthHeader(settings, input.launchSendsCustomAuthHeader)) {
    throw claudeNoLoginStartFailure(authError)
  }
  return claudeSettingsExternalAuthSnapshot(settings)
}
