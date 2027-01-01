// `bot-member-limit` for screens, followed as the person's role changes.
import { useCallback, useSyncExternalStore } from 'react'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { useConfirmedBotOthersWorkScope } from '@/lib/bot-own-work'
import {
  botMemberReason,
  opensAgentAt,
  sharedBotOnHost,
  workspaceMemberReason,
  type AgentPlace
} from '@/lib/workspace/ownership/bot-member-limit'
import { useBotChatOfSession } from '@/components/bots/chat-tree/use-bot-chat-tree'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import type { Bot } from '#shared/bot-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

export function useWorkspaceMemberReason(workspaceId: string | null): string | null {
  return useSyncExternalStore(subscribeToBotChanges, () =>
    workspaceMemberReason(useAppStore.getState(), workspaceId)
  )
}

/** The same for the bot of the chat drawn here. */
export function useChatMemberReason(): string | null {
  return useWorkspaceMemberReason(useNativeChatVisualOwner()?.worktreeId ?? null)
}

/** `opensAgentAt` for the rows and links of a chat in `workspaceId`. */
export function useOpensAgentAt(
  workspaceId: string | null
): (place?: AgentPlace | null) => boolean {
  const reason = useWorkspaceMemberReason(workspaceId)
  return useCallback((place) => opensAgentAt(reason, workspaceId, place), [reason, workspaceId])
}

/** The same for the chat drawn here. */
export function useChatOpensAgentAt(): (place?: AgentPlace | null) => boolean {
  return useOpensAgentAt(useNativeChatVisualOwner()?.worktreeId ?? null)
}

/** The same for renaming, deleting or rewinding a chat: theirs is their own to manage, one shared with
 *  them its own person's. */
export function useMemberChatReason(bot: Bot | null, sessionId: string | null): string | null {
  const reason = botMemberReason(bot)
  const others = useConfirmedBotOthersWorkScope(reason ? bot : null)
  // The host counts a shared chat as theirs, so their lists and news show it.
  const chat = useBotChatOfSession(
    isBotChatSharingReleased() && reason ? bot : null,
    sessionId ?? ''
  )
  const sharedWithThem =
    chat?.sharedWith !== undefined && chat.person?.accountId !== bot?.shareViewer?.accountId
  // Not known yet counts as somebody else's.
  return sessionId && (others === null || others.hasChat(sessionId) || sharedWithThem)
    ? reason
    : null
}

/** Why this person can't change a chat's permissions (`bot`), and the rest of it (`chat`). */
export function useChatMemberLimits(
  target: RuntimeClientTarget,
  sessionId: string | null
): { bot: string | null; chat: string | null } {
  const hostId = getRuntimeTargetHostId(target)
  const bot = useSyncExternalStore(subscribeToBotChanges, () => sharedBotOnHost(hostId))
  return { bot: botMemberReason(bot), chat: useMemberChatReason(bot, sessionId) }
}
