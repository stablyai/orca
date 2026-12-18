import {
  antigravityChatAuthEnvironment,
  launchAntigravityChatAuth
} from '../../antigravity/antigravity-chat-auth-environment'
import { acpSpecRelays } from '../process/acp-relay-work-markers'
import {
  overlayEnvironmentVariables,
  overlayLaunchEnvironment
} from '../../../shared/shell/launch/environment-overlay'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentCommand
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type * as contract from './acp-launch-contract'
import { acpLaunchSpecForAccount, resolveAcpLaunchCommand } from './acp-launch-command'
import { keptRunningProviderRelayPid } from '../../provider-relay/app-provider-relays'
import {
  acpLaunchSettingsKey,
  type AcpLaunchInvocation,
  type AcpLaunchInvocationDeps
} from './acp-launch-invocation'

export async function readAcpLaunchInvocation(
  agentSpec: contract.AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  deps: AcpLaunchInvocationDeps
): Promise<AcpLaunchInvocation> {
  const baseSpec = acpLaunchSpecForAccount(agentSpec, accountHome)
  assertStructuredAgentResolutionCurrent(deps.operation)
  const base = await deps.resolveEnvironment()
  assertStructuredAgentResolutionCurrent(deps.operation)
  const env: Record<string, string> = baseSpec.account.environment(
    accountHome,
    overlayEnvironmentVariables(base, deps.resolveLaunchEnv?.(baseSpec.agent), process.platform)
  )
  const commandSettings = deps.resolveCommandSettings?.()
  const settingsKey = commandSettings ? acpLaunchSettingsKey(baseSpec.agent, commandSettings) : null
  const isSettingsCurrent =
    deps.resolveCommandSettings && settingsKey !== null
      ? () => acpLaunchSettingsKey(baseSpec.agent, deps.resolveCommandSettings!()) === settingsKey
      : undefined
  const auth = launchAntigravityChatAuth(baseSpec, commandSettings?.antigravityChatAuth)
  const spec = baseSpec.dialectForAuth
    ? { ...baseSpec, dialect: baseSpec.dialectForAuth(auth) }
    : baseSpec
  const scrubbed = spec.scrubEnvironment?.(env, deps.inheritedEnv ?? process.env, auth) ?? []
  const authEnv = auth ? await antigravityChatAuthEnvironment(auth, env) : undefined
  if (auth) {
    assertStructuredAgentResolutionCurrent(deps.operation)
  }
  const resolved = overlayLaunchEnvironment(
    { env, envToDelete: scrubbed },
    process.platform,
    authEnv,
    spec.env
  )
  const kept =
    deps.chat !== undefined &&
    acpSpecRelays(spec) &&
    keptRunningProviderRelayPid(deps.chat) !== null
  let invocation: StructuredAgentCommand & { version?: string; kept?: contract.AcpKeptLaunch }
  try {
    invocation = {
      ...resolveAcpLaunchCommand(spec, resolved.env, { ...deps, commandSettings }),
      ...(kept ? { kept: 'running' } : {})
    }
  } catch (error) {
    if (!kept) {
      throw error
    }
    invocation = { command: spec.command, prefixArgs: [], kept: 'only' }
  }
  const defaultEnv = commandSettings?.agentDefaultEnv?.[spec.agent]
  const optional = {
    ...(defaultEnv ? { defaultEnv } : {}),
    ...(auth ? { antigravityChatAuth: auth } : {}),
    ...(isSettingsCurrent ? { isSettingsCurrent } : {})
  }
  const baseInvocation = { ...invocation, ...resolved, ...optional, spec }
  const authSnapshot = spec.captureAuthSnapshot?.(baseInvocation)
  return authSnapshot ? { ...baseInvocation, authSnapshot } : baseInvocation
}
