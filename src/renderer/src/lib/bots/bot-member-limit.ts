// What a team Member may do with a bot shared with them, decided here for every screen: they use the
// bot; only its Admins change it, or open anything else on its computer. Everyone else has no limit.
import { useSyncExternalStore } from 'react'
import { readBots, readHostBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botMemberSentence } from './bot-member-refusal'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store'
import { useBotOthersWorkScope } from '@/lib/bot-own-work'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { Bot } from '#shared/bot-types'
import { resolveWorkspaceAgent } from '#shared/bots/work/workspace-agent-resolution'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

type ViewedBot = Pick<Bot, 'shareViewer'>

/** Why this person can't change the bot, with whom to ask; null when they can. */
export function botMemberReason(bot: ViewedBot | null | undefined): string | null {
  return bot?.shareViewer?.role === 'member'
    ? botMemberSentence(bot.shareViewer.admins ?? [])
    : null
}

/** The same for everything on `hostId`: a shared bot's host lists that bot alone. */
export function hostMemberReason(hostId: ExecutionHostId): string | null {
  return botMemberReason(sharedBotOnHost(hostId))
}

function sharedBotOnHost(hostId: ExecutionHostId): Bot | null {
  return readHostBots(hostId).find((bot) => bot.shareViewer) ?? null
}

/** The shared bot whose computer `hostId` is, as this person sees it; null anywhere else. */
export function useSharedBotOnHost(hostId: ExecutionHostId): Bot | null {
  return useSyncExternalStore(subscribeToBotChanges, () => sharedBotOnHost(hostId))
}

/** The same for a workspace: the bot's Home, someone's view of it, or another one on its computer. */
export function workspaceMemberReason(
  state: WorktreeRuntimeOwnerState,
  workspaceId: string | null
): string | null {
  if (!workspaceId) {
    return null
  }
  const bot = resolveWorkspaceAgent(readBots(), workspaceId)?.agent
  if (bot) {
    return botMemberReason(bot)
  }
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, workspaceId)
  return environmentId ? hostMemberReason(toRuntimeExecutionHostId(environmentId)) : null
}

/** `workspaceMemberReason` for the active store, followed as the person's role changes. */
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
