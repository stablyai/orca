// `bot-member-limit` for screens, followed as the person's role changes.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { botHostHasCapability } from '@/lib/bot-host-capability'
import { useBotHostHas } from '@/lib/bot-host-status'
import { useConfirmedBotOthersWorkScope } from '@/lib/bot-own-work'
import {
  botMemberReason,
  opensAgentAt,
  sharedBotOnHost,
  workspaceMemberReason,
  type AgentPlace
} from '@/lib/workspace/ownership/bot-member-limit'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import {
  readSharedBotHosts,
  sharedBotHostOf,
  subscribeSharedBotHosts,
  useSharedBotHostOf
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useRuntimeStatusesViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '@/store'
import { BOTS_SHARE_SETTINGS_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { isOthersBot } from '@/lib/bots/others-bot'
import { isBotLevelsReleased } from '#shared/bots/sharing/bot-levels-release'
import type { Bot } from '#shared/bot-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/** What this person may change of a bot: its owner everything; somebody with full access all but who has
 *  it and what reaches the owner's other bots; a team Member, anyone on a host too old for it, or of a bot that is still another owner's, nothing. */
export function useBotAccess(bot: BotOnHost): BotAccess {
  const shared = useSharedBotHostOf(bot.hostId) !== null
  const hostLets = useBotHostHas(bot.hostId, BOTS_SHARE_SETTINGS_CAPABILITY)
  return botAccessOf(bot, shared, hostLets)
}

type BotAccess = 'owner' | 'full' | 'use'
type BotOnHost = Pick<Bot, 'hostId' | 'shareViewer' | 'belongsTo'>

function botAccessOf(bot: BotOnHost, shared: boolean, hostLets: boolean): BotAccess {
  if (isOthersBot(bot)) {
    return 'use'
  }
  if (!shared) {
    return 'owner'
  }
  return isBotLevelsReleased() && hostLets && bot.shareViewer && botMemberReason(bot) === null
    ? 'full'
    : 'use'
}

/** Those of `bots` this person may change at all. */
export function useBotsToChange(bots: readonly Bot[]): readonly Bot[] {
  const sharedHosts = useSyncExternalStore(subscribeSharedBotHosts, readSharedBotHosts)
  const select = useCallback(
    (statuses: RuntimeStatuses) =>
      // One string, so a status that changes none of it wakes nothing.
      bots
        .map((bot) => {
          const shared = sharedHosts.length > 0 && sharedBotHostOf(bot.hostId) !== null
          const hostLets =
            shared && botHostHasCapability(bot.hostId, BOTS_SHARE_SETTINGS_CAPABILITY, statuses)
          return botAccessOf(bot, shared, hostLets) === 'use' ? '-' : '+'
        })
        .join(''),
    [bots, sharedHosts]
  )
  const mayChange = useRuntimeStatusesViewSelector(select)
  return useMemo(
    () => (mayChange.includes('-') ? bots.filter((_bot, at) => mayChange[at] === '+') : bots),
    [bots, mayChange]
  )
}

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

/** The same for renaming, deleting or rewinding a chat: theirs is their own to manage. */
export function useMemberChatReason(bot: Bot | null, sessionId: string | null): string | null {
  const reason = botMemberReason(bot)
  const others = useConfirmedBotOthersWorkScope(reason ? bot : null)
  // Not known yet counts as somebody else's.
  return sessionId && (others === null || others.isOthersChat(sessionId)) ? reason : null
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
