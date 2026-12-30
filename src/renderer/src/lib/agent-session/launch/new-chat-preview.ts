import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { applyAgentCopy, findAgentCopy } from '#shared/agent-launch/catalog/agent-copies'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { structuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'

type LaunchSeedSettings = GlobalSettings | null | undefined

export function createLaunchSeedSelector(agent: TuiAgent | null, agentCopy?: string) {
  let previous: LaunchSeedSettings
  let seed: ReturnType<typeof structuredLaunchSeedOptions>
  return (settings: LaunchSeedSettings) => {
    if (settings !== previous) {
      if (agentCopy) {
        const copy = findAgentCopy(settings, agentCopy)
        seed =
          settings && copy && copy.agent === agent
            ? structuredLaunchSeedOptions(applyAgentCopy(settings, copy), agent)
            : undefined
      } else {
        seed = agent ? structuredLaunchSeedOptions(settings, agent, 'chat') : undefined
      }
      previous = settings
    }
    return seed
  }
}

export function hostLaunchSeedRequest(
  target: RuntimeClientTarget | null,
  worktree: string | undefined,
  agent: TuiAgent | null,
  agentCopy?: string
) {
  if (target?.kind !== 'environment' || !worktree || !agent) {
    return null
  }
  return {
    key: JSON.stringify([target.environmentId, agent, agentCopy]),
    params: {
      worktree,
      ...(agentCopy ? { agentCopy } : {}),
      agent
    } satisfies RpcSendParams<'agentSession.createSupport'>
  }
}
