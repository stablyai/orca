// `bot-member-limit` for screens, followed as the person's role changes.
import { useSyncExternalStore } from 'react'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { useBotOthersWorkScope } from '@/lib/bot-own-work'
import {
  botMemberReason,
  sharedBotOnHost,
  workspaceMemberReason
} from '@/lib/workspace/ownership/bot-member-limit'
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'
import { resolveWorkspaceAgent } from '#shared/bots/work/workspace-agent-resolution'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export function useSharedBotOnHost(hostId: ExecutionHostId): Bot | null {
  return useSyncExternalStore(subscribeToBotChanges, () => sharedBotOnHost(hostId))
}

export function useWorkspaceMemberReason(workspaceId: string | null): string | null {
  return useSyncExternalStore(subscribeToBotChanges, () =>
    workspaceMemberReason(useAppStore.getState(), workspaceId)
  )
}

/** The same for renaming, deleting or rewinding a chat: theirs is their own to manage. */
export function useMemberChatReason(bot: Bot | null, sessionId: string | null): string | null {
  const reason = botMemberReason(bot)
  const others = useBotOthersWorkScope(reason ? bot : null)
  return sessionId && others.hasChat(sessionId) ? reason : null
}

/** `useMemberChatReason` for a chat shown in a workspace. */
export function useWorkspaceMemberChatReason(
  workspaceId: string | null,
  sessionId: string | null
): string | null {
  const bot = useSyncExternalStore(subscribeToBotChanges, () =>
    workspaceId && sessionId
      ? (resolveWorkspaceAgent(readBots(), workspaceId)?.agent ?? null)
      : null
  )
  return useMemberChatReason(bot, sessionId)
}
