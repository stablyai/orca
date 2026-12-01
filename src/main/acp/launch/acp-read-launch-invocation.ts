import { assertStructuredAgentResolutionCurrent } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import {
  launchAntigravityChatAuth,
  antigravityChatAuthEnvironment
} from '../../antigravity/antigravity-chat-auth-environment'
import { acpLaunchSpecForAccount, resolveAcpLaunchCommand } from './acp-launch-command'
import type { AcpLaunchSpec } from './acp-launch-contract'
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
  const invocation = resolveAcpLaunchCommand(spec, env, { ...deps, commandSettings })
  return { ...invocation, env, envToDelete, spec, ...(auth ? { antigravityChatAuth: auth } : {}) }
}
