import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAttachParams } from './structured-agent-session-attach'

type LaunchArgsResolver = (
  provider: AgentSessionRecord['provider']
) => Promise<string[] | undefined> | string[] | undefined

export async function pinnedAgentSessionLaunchArgs(
  resolver: LaunchArgsResolver | undefined,
  params: AgentSessionAttachParams
): Promise<{ launchArgs: string[] } | Record<string, never>> {
  const launchArgs = params.launchArgs ?? (await resolver?.(params.provider))
  return launchArgs ? { launchArgs: [...launchArgs] } : {}
}
