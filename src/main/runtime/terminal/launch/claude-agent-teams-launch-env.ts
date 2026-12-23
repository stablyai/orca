import { MCP_TOKEN_ENV } from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { PROXY_ENVIRONMENT_KEYS } from '../../../../shared/network/network-proxy'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'
import { applyClaudeLaunchPreparation } from '../../../claude-accounts/runtime-auth/environment'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import {
  claudeAgentTeamsPrefixArgs,
  formatClaudeCommandOverrideError,
  pathWithManagedAgentFallbacks
} from '../../../claude-accounts/sign-in/claude-command-login-env'
import { withLoopbackNoProxy } from '../../../mcp-servers/session-mcp-tools'
import { resolveStructuredAgentCommandAsync } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  extractExplicitProxyEnv,
  overriddenGlobalProxyEnvKeys,
  overlayWithScrubbedProxyEnv,
  proxyDeletionsAbsentFrom,
  readExplicitAgentDefaultEnv,
  replacedProxyUpperKeys
} from '../../agent-session/environment/structured-agent-launch-env'

const ALL_PROXY_UPPER_KEYS = new Set(PROXY_ENVIRONMENT_KEYS.map((key) => key.toUpperCase()))
const REFRESH_RUNTIME_ONLY_UPPER_KEYS = new Set([
  'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS',
  'TMUX',
  'TMUX_PANE',
  'TERM',
  'COLORTERM',
  'ORCA_PAIRING_CODE',
  'ORCA_ENVIRONMENT',
  MCP_TOKEN_ENV
])
export const CLAUDE_ACCOUNT_PROPAGATED_UPPER_KEYS = new Set([
  'CLAUDE_CONFIG_DIR',
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
])

/** Proxy keys absent from a full leader terminal snapshot so teammates do not inherit host/daemon proxies the leader unset. */
function absentTerminalProxyEnvKeys(
  terminalEnv: Readonly<Record<string, string | undefined>>,
  inheritedEnv: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform
): string[] {
  const present = new Set(
    Object.entries(terminalEnv)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key)
  )
  const keys = new Set<string>()
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    if (!present.has(key)) {
      keys.add(key)
    }
  }
  if (platform === 'win32') {
    for (const existing of Object.keys(inheritedEnv)) {
      if (ALL_PROXY_UPPER_KEYS.has(existing.toUpperCase()) && !present.has(existing)) {
        keys.add(existing)
      }
    }
  }
  return [...keys]
}

export type ClaudeAgentTeamsLaunchSettings = Partial<
  Pick<
    GlobalSettings,
    'agentCmdOverrides' | 'agentDefaultEnv' | 'httpProxyUrl' | 'httpProxyBypassRules'
  >
>

function hasKey(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform
): boolean {
  if (platform !== 'win32') {
    return env[name] !== undefined
  }
  const upper = name.toUpperCase()
  return Object.entries(env).some(
    ([key, value]) => value !== undefined && key.toUpperCase() === upper
  )
}

function isNoProxyKey(key: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32'
    ? key.toUpperCase() === 'NO_PROXY'
    : key === 'NO_PROXY' || key === 'no_proxy'
}

export { extractExplicitProxyEnv }

/** Extracts explicit Claude account routing vars from a leader's env for teammate propagation. */
export function extractExplicitClaudeAccountEnv(
  env: Readonly<Record<string, string | undefined>> | undefined
): Record<string, string> {
  if (!env) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' &&
        CLAUDE_ACCOUNT_PROPAGATED_UPPER_KEYS.has(entry[0].toUpperCase())
    )
  )
}

/** Resolves `claude-agent-teams` env (falling back to `claude`), proxy scrub keys, and runnable command override. */
export async function prepareClaudeAgentTeamsSettingsAndCommand(args: {
  settings: ClaudeAgentTeamsLaunchSettings
  terminalEnv: Readonly<Record<string, string | undefined>>
  pathEnv: string | undefined
  platform?: NodeJS.Platform
}): Promise<{
  mergedAgentEnv: Record<string, string>
  settingsEnv: Record<string, string>
  proxyEnvToDelete: string[]
  commandOverride: { command: string; prefixArgs: string[] } | null
}> {
  const platform = args.platform ?? process.platform
  const claudeEnv = readExplicitAgentDefaultEnv('claude', args.settings)
  const teamsEnv = readExplicitAgentDefaultEnv('claude-agent-teams', args.settings)
  const mergedAgentEnv = overlayWithScrubbedProxyEnv(claudeEnv, teamsEnv, teamsEnv, platform)
  const proxyEnvToDelete = overriddenGlobalProxyEnvKeys(mergedAgentEnv, args.terminalEnv, platform)
  // Leave terminal proxy state untouched when neither agent config sets a proxy (preserves manual unset/NO_PROXY).
  const settingsEnv = Object.fromEntries(
    Object.entries(mergedAgentEnv).filter(([key]) => {
      // Proxy keys from agent settings replace global/inherited proxies; other keys preserve explicit terminal exports.
      return ALL_PROXY_UPPER_KEYS.has(key.toUpperCase()) || !hasKey(args.terminalEnv, key, platform)
    })
  )
  const override = args.settings.agentCmdOverrides?.claude?.trim() ?? ''
  // Resolve the Command override using the same PATH the leader child will actually run with.
  const configuredPath = readEnvironmentVariable(settingsEnv, 'PATH', platform) ?? args.pathEnv
  const lookupPath = pathWithManagedAgentFallbacks(configuredPath, platform)
  // Fail closed: any non-empty Command override must resolve as a runnable program instead of silently running stock claude.
  const commandOverride = override
    ? await resolveStructuredAgentCommandAsync('claude', args.settings, {
        platform,
        ...(lookupPath !== undefined ? { pathEnv: lookupPath } : {})
      }).catch((error: unknown) => {
        throw formatClaudeCommandOverrideError(error)
      })
    : null
  return {
    mergedAgentEnv,
    settingsEnv,
    proxyEnvToDelete,
    commandOverride: commandOverride
      ? {
          command: commandOverride.command,
          prefixArgs: claudeAgentTeamsPrefixArgs(
            commandOverride.command,
            commandOverride.prefixArgs,
            platform
          )
        }
      : null
  }
}

function readDefinedEnv(env: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

export type ClaudeAgentTeamsLeaderLaunchResult = {
  env: Record<string, string>
  envToDelete: string[]
  command?: string
  prefixArgs?: string[]
}

/** Assembles leader baseEnv, teammate extraEnv, envToDelete, and runnable command override before team registration. */
export async function prepareClaudeAgentTeamsLeaderLaunch(args: {
  baseEnv?: Record<string, string>
  /** Saved non-account launchConfig.agentEnv keys forwarded on native window-refresh paths (when settings are omitted). */
  launchAgentEnv?: Readonly<Record<string, string>>
  settings?: ClaudeAgentTeamsLaunchSettings
  includeHostLaunchSettings?: boolean
  prepareAuth?: () => Promise<ClaudeRuntimeAuthPreparation | null>
}): Promise<{
  baseEnv: Record<string, string | undefined>
  extraEnv: Record<string, string>
  /** Account-routing env propagated only into team.baseEnv (never saved into launchConfig.agentEnv). */
  teamOnlyEnv: Record<string, string>
  envToDelete: string[]
  commandOverride: { command: string; prefixArgs: string[] } | null
}> {
  // Paired/remote callers never receive host agentDefaultEnv secrets, and fail closed if the host sets a Claude Command override.
  if (
    args.includeHostLaunchSettings === false &&
    args.settings?.agentCmdOverrides?.claude?.trim()
  ) {
    throw new Error(
      'the claude Command setting cannot be resolved for a paired/remote agentTeams.prepareLaunch caller. Update Settings -> Agents -> Claude Code -> Command or run `orca claude-teams` locally on the host.'
    )
  }
  const effectiveSettings = args.includeHostLaunchSettings !== false ? args.settings : undefined
  const platform = process.platform
  const rawBaseEnv: Record<string, string | undefined> = { ...process.env, ...args.baseEnv }
  const preparedSettings = effectiveSettings
    ? await prepareClaudeAgentTeamsSettingsAndCommand({
        settings: effectiveSettings,
        terminalEnv: args.baseEnv ?? rawBaseEnv,
        pathEnv: readEnvironmentVariable(rawBaseEnv, 'PATH', platform),
        platform
      })
    : null
  // Decide proxy ownership per key: keep leader terminal values/unsets for every proxy key the agent env does not replace.
  const agentReplacedUpper = preparedSettings
    ? replacedProxyUpperKeys([preparedSettings.mergedAgentEnv])
    : new Set<string>()
  const terminalProxyEnv = Object.fromEntries(
    Object.entries(extractExplicitProxyEnv(args.baseEnv)).filter(
      ([key]) => !agentReplacedUpper.has(key.toUpperCase())
    )
  )
  const unsetTerminalProxyKeys =
    preparedSettings && args.baseEnv
      ? absentTerminalProxyEnvKeys(args.baseEnv, process.env, platform).filter(
          (key) => !agentReplacedUpper.has(key.toUpperCase())
        )
      : []
  const rawProxyDeletions = [
    ...new Set([
      ...(preparedSettings?.proxyEnvToDelete ?? []),
      ...overriddenGlobalProxyEnvKeys(terminalProxyEnv, process.env, platform),
      ...unsetTerminalProxyKeys
    ])
  ]
  for (const key of rawProxyDeletions) {
    delete rawBaseEnv[key]
  }
  const overlaidBase: Record<string, string | undefined> = preparedSettings
    ? overlayEnvironmentVariables(rawBaseEnv, preparedSettings.settingsEnv, platform)
    : rawBaseEnv
  const hasRelay = Boolean(overlaidBase[MCP_TOKEN_ENV])
  const touchedNoProxy =
    rawProxyDeletions.some((key) => isNoProxyKey(key, platform)) ||
    Object.keys(preparedSettings?.settingsEnv ?? {}).some((key) => isNoProxyKey(key, platform))
  const baseEnv: Record<string, string | undefined> =
    hasRelay && touchedNoProxy
      ? { ...overlaidBase, ...withLoopbackNoProxy(readDefinedEnv(overlaidBase)) }
      : overlaidBase
  const effectiveProxyOverride: Record<string, string> = {
    ...terminalProxyEnv,
    ...extractExplicitProxyEnv(preparedSettings?.mergedAgentEnv)
  }
  const finalProxyDeletions = [
    ...new Set([
      ...proxyDeletionsAbsentFrom(effectiveProxyOverride, baseEnv, process.env, platform),
      ...unsetTerminalProxyKeys.filter((key) => !Object.hasOwn(baseEnv, key))
    ])
  ]
  const proxyEnvToDelete = hasRelay
    ? finalProxyDeletions.filter((key) => !isNoProxyKey(key, platform))
    : finalProxyDeletions
  const auth = args.prepareAuth ? await args.prepareAuth() : null
  const authEnvToDelete = auth ? applyClaudeLaunchPreparation(baseEnv, auth, platform) : []
  const envToDelete = [...new Set([...proxyEnvToDelete, ...authEnvToDelete])]
  // Propagate every merged agent setting (or refreshed non-account launchConfig.agentEnv key) the leader ended up with.
  const teammateEnv: Record<string, string> = { ...terminalProxyEnv }
  if (!preparedSettings && args.launchAgentEnv && args.baseEnv) {
    for (const key of Object.keys(args.launchAgentEnv)) {
      const upper = key.toUpperCase()
      if (
        CLAUDE_ACCOUNT_PROPAGATED_UPPER_KEYS.has(upper) ||
        ALL_PROXY_UPPER_KEYS.has(upper) ||
        REFRESH_RUNTIME_ONLY_UPPER_KEYS.has(upper) ||
        upper.startsWith('ORCA_AGENT_TEAMS_')
      ) {
        continue
      }
      const value = readEnvironmentVariable(args.baseEnv, key, platform)
      if (value !== undefined) {
        teammateEnv[key] = value
      }
    }
  }
  for (const key of Object.keys(preparedSettings?.mergedAgentEnv ?? {})) {
    const resolvedValue = readEnvironmentVariable(baseEnv, key, platform)
    if (resolvedValue !== undefined) {
      teammateEnv[key] = resolvedValue
    }
  }
  for (const key of authEnvToDelete) {
    delete teammateEnv[key]
  }
  // Keep refreshed native leader account-routing vars out of launch.env so saved launchConfig.agentEnv never captures them.
  const teamOnlyEnv = preparedSettings ? {} : extractExplicitClaudeAccountEnv(args.baseEnv)
  for (const key of authEnvToDelete) {
    delete teamOnlyEnv[key]
  }
  return {
    baseEnv,
    extraEnv: { ...teammateEnv, ...(auth ? auth.envPatch : {}) },
    teamOnlyEnv,
    envToDelete,
    commandOverride: preparedSettings?.commandOverride ?? null
  }
}
