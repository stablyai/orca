import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAttachParams } from './structured-agent-session-attach'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

type LaunchEnvResolver = (
  provider: AgentSessionRecord['provider']
) => Promise<Record<string, string> | undefined> | Record<string, string> | undefined

type LaunchArgsResolver = (
  provider: AgentSessionRecord['provider']
) => Promise<string[] | undefined> | string[] | undefined

export async function pinnedAgentSessionLaunchEnv(
  resolver: LaunchEnvResolver | undefined,
  params: AgentSessionAttachParams,
  assertActive?: () => void
): Promise<{ launchEnv: Record<string, string> } | Record<string, never>> {
  if (!resolver) {
    return {}
  }
  const launchEnv = await resolver(params.provider)
  assertActive?.()
  return {
    launchEnv: {
      ...launchEnv,
      ...(isLegacyAgentSessionAccountHome(params.accountHome)
        ? { [params.accountHome.variable]: params.accountHome.path }
        : {})
    }
  }
}

export async function pinnedAgentSessionLaunchArgs(
  resolver: LaunchArgsResolver | undefined,
  params: AgentSessionAttachParams,
  assertActive?: () => void
): Promise<{ launchArgs: string[] } | Record<string, never>> {
  const launchArgs = params.launchArgs ?? (await resolver?.(params.provider))
  assertActive?.()
  return launchArgs ? { launchArgs: [...launchArgs] } : {}
}
