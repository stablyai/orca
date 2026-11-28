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
  const spec = acpLaunchSpecForAccount(agentSpec, accountHome)
  assertStructuredAgentResolutionCurrent(deps.operation)
  const base = await deps.resolveEnvironment()
  assertStructuredAgentResolutionCurrent(deps.operation)
  const env: Record<string, string> = spec.account.environment(
    accountHome,
    overlayEnvironmentVariables(base, deps.resolveLaunchEnv?.(spec.agent), process.platform)
  )
  const commandSettings = deps.resolveCommandSettings?.()
  // Orca's account-type setting reaches only agy run on a home Orca owns.
  const antigravityChatAuth = launchAntigravityChatAuth(spec, commandSettings?.antigravityChatAuth)
  const envToDelete =
    spec.scrubEnvironment?.(env, deps.inheritedEnv ?? process.env, antigravityChatAuth) ?? []
  if (antigravityChatAuth) {
    Object.assign(env, await antigravityChatAuthEnvironment(antigravityChatAuth, env))
    assertStructuredAgentResolutionCurrent(deps.operation)
  }
  Object.assign(env, spec.env)
  return {
    ...resolveAcpLaunchCommand(spec, env, { ...deps, commandSettings }),
    env,
    envToDelete,
    spec,
    ...(antigravityChatAuth ? { antigravityChatAuth } : {})
  }
}
