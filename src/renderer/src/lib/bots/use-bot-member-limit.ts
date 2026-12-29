// `bot-member-limit` for screens, followed as the person's role changes.
import { useSyncExternalStore } from 'react'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { useConfirmedBotOthersWorkScope } from '@/lib/bot-own-work'
import {
  botMemberReason,
  hostMemberReason,
  sharedBotOnHost,
  workspaceMemberReason
} from '@/lib/workspace/ownership/bot-member-limit'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'
import { resolveWorkspaceAgent } from '#shared/bots/work/workspace-agent-resolution'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export function useSharedBotOnHost(hostId: ExecutionHostId): Bot | null {
  return useSyncExternalStore(subscribeToBotChanges, () => sharedBotOnHost(hostId))
}

/** Why this person can't change the bot of the chat drawn here. */
export function useChatMemberReason(): string | null {
  const target = useNativeChatVisualOwner()?.target
  return useSyncExternalStore(subscribeToBotChanges, () =>
    target ? hostMemberReason(getRuntimeTargetHostId(target)) : null
  )
}

export function useWorkspaceMemberReason(workspaceId: string | null): string | null {
  return useSyncExternalStore(subscribeToBotChanges, () =>
    workspaceMemberReason(useAppStore.getState(), workspaceId)
  )
}

/** The same for renaming, deleting or rewinding a chat: theirs is their own to manage. */
export function useMemberChatReason(bot: Bot | null, sessionId: string | null): string | null {
  const reason = botMemberReason(bot)
  const others = useConfirmedBotOthersWorkScope(reason ? bot : null)
  // Not known yet counts as somebody else's.
  return sessionId && (others === null || others.hasChat(sessionId)) ? reason : null
}

/** Why this person can't change a chat's permissions (`bot`), and the rest of it (`chat`). */
export function useChatMemberLimits(
  target: RuntimeClientTarget,
  sessionId: string
): { bot: string | null; chat: string | null } {
  const bot = useSharedBotOnHost(getRuntimeTargetHostId(target))
  return { bot: botMemberReason(bot), chat: useMemberChatReason(bot, sessionId) }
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
