import { homedir } from 'node:os'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type {
  AgentModelCatalogLookup,
  AgentModelCatalogProbeContext
} from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import { acpLaunchSpecForAccount } from '../launch/acp-launch-command'
import type { AcpLaunchInvocation, AcpLaunchInvocationDeps } from '../launch/acp-launch-invocation'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { resolveAcpLaunchInvocation } from '../launch/acp-structured-launch-resolution'
import { acpModelCatalogStampWithConfig } from './acp-model-catalog-input-stamp'
import type { AcpModelConfigInput } from './acp-model-discovery-policy'

export async function resolveAcpModelCatalogListingInput(
  agentSpec: AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  workspace: string,
  lookup: AgentModelCatalogLookup,
  operation: StructuredAgentResolutionOperation | undefined,
  context: AgentModelCatalogProbeContext | undefined,
  deps: AcpLaunchInvocationDeps & {
    resolveSavedEnvironment?: () => Promise<Record<string, string>>
  }
): Promise<
  AcpLaunchInvocation & {
    discovery: AcpLaunchSpec['modelDiscovery']
    cwd: string
    inputStamp: string
    configEffortsInput: AcpModelConfigInput
  }
> {
  assertStructuredAgentResolutionCurrent(operation)
  const accountSpec = acpLaunchSpecForAccount(agentSpec, accountHome)
  const discovery = accountSpec.modelDiscovery
  if (discovery.kind === 'unavailable') {
    throw new Error(discovery.reason)
  }
  const cwd = deps.homePath ?? homedir()
  const invocation = await resolveAcpLaunchInvocation(accountSpec, accountHome, {
    ...deps,
    ...(context?.projectEnv ? { projectEnv: context.projectEnv } : {}),
    ...(lookup !== 'recover'
      ? {
          resolveEnvironment: deps.resolveSavedEnvironment ?? deps.resolveEnvironment,
          refreshEnvironmentAfterMiss: undefined
        }
      : {}),
    operation,
    resolveWorkingDirectory: () => cwd
  })
  assertStructuredAgentResolutionCurrent(operation)
  const { inputStamp, configEffortsInput } = await acpModelCatalogStampWithConfig(invocation.spec, {
    command: invocation.command,
    prefixArgs: invocation.prefixArgs,
    env: invocation.env,
    homePath: cwd,
    workspace,
    ...(context?.projectEnv ? { projectEnv: context.projectEnv } : {})
  })
  return { ...invocation, discovery, cwd, inputStamp, configEffortsInput }
}
