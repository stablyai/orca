import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentCommand
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import {
  launchAntigravityChatAuth,
  antigravityChatAuthEnvironment
} from '../../antigravity/antigravity-chat-auth-environment'
import { acpLaunchSpecForAccount, resolveAcpLaunchCommand } from './acp-launch-command'
import { acpSpecRelays } from '../process/acp-relay-work-markers'
import { keptRunningProviderRelayPid } from '../../provider-relay/app-provider-relays'
import type { AcpKeptLaunch, AcpLaunchSpec } from './acp-launch-contract'
import type {
  AcpLaunchInvocation,
  AcpLaunchInvocationDeps
} from './acp-structured-launch-resolution'

export async function readAcpLaunchInvocation(
  agentSpec: AcpLaunchSpec,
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
  const auth = launchAntigravityChatAuth(baseSpec, commandSettings?.antigravityChatAuth)
  const spec = baseSpec.dialectForAuth
    ? { ...baseSpec, dialect: baseSpec.dialectForAuth(auth) }
    : baseSpec
  const envToDelete = spec.scrubEnvironment?.(env, deps.inheritedEnv ?? process.env, auth) ?? []
  if (auth) {
    Object.assign(env, await antigravityChatAuthEnvironment(auth, env))
    assertStructuredAgentResolutionCurrent(deps.operation)
  }
  Object.assign(env, spec.env)
  const kept =
    deps.chat !== undefined &&
    acpSpecRelays(spec) &&
    keptRunningProviderRelayPid(deps.chat) !== null
  let invocation: StructuredAgentCommand & { version?: string; kept?: AcpKeptLaunch }
  try {
    invocation = {
      ...resolveAcpLaunchCommand(spec, env, { ...deps, commandSettings }),
      ...(kept ? { kept: 'running' } : {})
    }
  } catch (error) {
    if (!kept) {
      throw error
    }
    invocation = { command: spec.command, prefixArgs: [], kept: 'only' }
  }
  return { ...invocation, env, envToDelete, spec, ...(auth ? { antigravityChatAuth: auth } : {}) }
}
