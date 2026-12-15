import { useAppStore } from '@/store'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

// Cmd+K asks the opened destination's composer for focus outright; the sidebar reveal waits on that focus.

/** The workspace's active unified tab, so Cmd+J focuses and reveals whichever tab opened. */
export function activeTabOf(workspaceId: string): string | null {
  return selectActiveTabForWorktree(useAppStore.getState(), workspaceId)?.id ?? null
}

/** The group's active room tab as its open just showed or added it; null if a non-room tab is in front. */
export function roomTabOf(group: Pick<BotGroup, 'id' | 'folderWorkspaceId'>): string | null {
  const workspace = folderWorkspaceKey(group.folderWorkspaceId)
  const active = selectActiveTabForWorktree(useAppStore.getState(), workspace)
  if (active) {
    return active.contentType === 'room' ? active.id : null
  }
  const tabs = useAppStore.getState().unifiedTabsByWorktree[workspace]
  return tabs?.find((tab) => tab.contentType === 'room' && tab.entityId === group.id)?.id ?? null
}

/** A tab with no chat composer ignores the request; one that mounts later takes it when it does. */
export function requestOpenedChatFocus(tabId: string | null): void {
  if (tabId) {
    requestNativeChatComposerFocus(tabId)
  }
}

/** The bot as its host lists it now, by host and id; null once it's gone. */
export function readListedBot(bot: Pick<Bot, 'hostId' | 'id'>): {
  kind: 'bot'
  paused: boolean
  hostId: ExecutionHostId
  homeWorkspaceKey: string
} | null {
  const live = readHostBots(bot.hostId).find((candidate) => candidate.id === bot.id)
  return live
    ? {
        kind: 'bot',
        paused: live.paused,
        hostId: bot.hostId,
        homeWorkspaceKey: folderWorkspaceKey(live.folderWorkspaceId)
      }
    : null
}

/** The group as its host lists it now; null once it's gone. */
export function readListedGroup(
  group: Pick<BotGroup, 'hostId' | 'id'>
): { kind: 'group'; paused: false; hostId: ExecutionHostId; homeWorkspaceKey: string } | null {
  const live = readBotGroups().find(
    (candidate) => candidate.hostId === group.hostId && candidate.id === group.id
  )
  return live
    ? {
        kind: 'group',
        paused: false,
        hostId: group.hostId,
        homeWorkspaceKey: folderWorkspaceKey(live.folderWorkspaceId)
      }
    : null
}
