import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import { assertStructuredAgentResolutionCurrent } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AcpLaunchInvocationDeps } from './acp-launch-invocation'
import type { AcpLaunchSpec } from './acp-launch-contract'

export async function resolveAcpLaunchEnvironment(
  spec: AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  deps: AcpLaunchInvocationDeps
): Promise<Record<string, string>> {
  const base = await deps.resolveEnvironment()
  assertStructuredAgentResolutionCurrent(deps.operation)
  const withProject = deps.projectEnv
    ? overlayEnvironmentVariables(deps.projectEnv, base, process.platform)
    : base
  return spec.account.environment(
    accountHome,
    overlayEnvironmentVariables(withProject, deps.resolveLaunchEnv?.(spec.agent), process.platform)
  )
}
