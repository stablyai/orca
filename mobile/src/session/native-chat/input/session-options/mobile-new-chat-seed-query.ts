import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { parseStructuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { defineHostQuery, useHostQuery } from '../../../../query/host-query'
import { settingsSignal } from '../../../../query/settings-query-signal'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { callAgentSession } from '../../agent-session/mobile-structured-agent-session-rpc'

const newChatSeedQuery = defineHostQuery({
  family: 'agentSession.createSupport',
  fetch: async (client, _target, { agent, worktree }: { agent: string; worktree: string }) =>
    parseStructuredLaunchSeedOptions(
      (await callAgentSession(client, 'agentSession.createSupport', { agent, worktree }))
        .seedOptions
    ) ?? null,
  staleTime: 0,
  // Settings, a pick in any chat, or another Claude account can change it while the page is open.
  signal: settingsSignal([
    'agentLaunchChoices',
    'nativeChatSessionOptions',
    'activeClaudeManagedAccountId',
    'activeClaudeManagedAccountIdsByRuntime'
  ])
})

/** The options a new chat starts with when nothing is picked: those in Settings, else the last picked. */
export function useNewChatSeed(args: {
  hostId: string | undefined
  client: RpcClient | null
  exec: ExecutionHostId
  agent: string | undefined
  /** A workspace, or the project it will be made in. */
  worktree: string | undefined
}): Record<string, string> | undefined {
  const { hostId = '', client, exec, agent = '', worktree = '' } = args
  const { data } = useHostQuery(
    newChatSeedQuery,
    { hostId, client },
    { exec },
    { agent, worktree },
    { enabled: Boolean(hostId && agent && worktree) }
  )
  return data ?? undefined
}
