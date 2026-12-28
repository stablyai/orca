import { useMemo } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  getBotSidebarEntries,
  type BotSidebarEntry
} from '../../../../../shared/bots/sidebar/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { WindowOwnershipLookup } from '../../../../../shared/window-ownership/window-ownership-lookup'
import { getSidebarWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import {
  readSharedBotHosts,
  sharedBotHostOf,
  useSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { SharedBotHostView } from '../../../../../shared/bots/shared-with-me/shared-bot-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'

/** A row's key across hosts: ids are random per host, so the same id on two hosts is two rows. */
export function botSidebarEntryKey(owner: { hostId: ExecutionHostId; id: string }): string {
  return `${owner.hostId}/${owner.id}`
}

function createSharedHostLookup(hosts: readonly SharedBotHostView[]) {
  if (hosts.length === 0 && readSharedBotHosts().length === 0) {
    return null
  }
  const byHost = new Map<ExecutionHostId, SharedBotHostView | null>(
    hosts.map((view) => [toRuntimeExecutionHostId(view.environmentId), view])
  )
  // A partial list falls back to the live catalog. Remember misses for this sort too.
  return (hostId: ExecutionHostId): SharedBotHostView | null => {
    const known = byHost.get(hostId)
    if (known !== undefined) {
      return known
    }
    const live = sharedBotHostOf(hostId)
    byHost.set(hostId, live)
    return live
  }
}

/** The Bots section's entries with `id` keyed by host and id, for ordering, drag and Cmd+J. A shared
 *  agent uses this viewer's local `sidebarOrder` if placed, else sorts by its local Accept `placedAt`. */
export function getHostKeyedBotSidebarEntries(
  bots: readonly Bot[],
  groups: readonly BotGroup[],
  workspaces: readonly FolderWorkspace[],
  sharedHosts: readonly SharedBotHostView[] = readSharedBotHosts()
): BotSidebarEntry<Bot, BotGroup, FolderWorkspace>[] {
  const sharedOf = createSharedHostLookup(sharedHosts)
  const viewedBots =
    sharedOf && sharedHosts.length > 0
      ? bots.map((bot) => {
          const sharedOrder = sharedOf(bot.hostId)?.sidebarOrder
          return sharedOrder !== undefined && bot.sidebarOrder !== sharedOrder
            ? { ...bot, sidebarOrder: sharedOrder }
            : bot
        })
      : bots
  return getBotSidebarEntries(
    viewedBots,
    groups,
    workspaces,
    sharedOf ? (owner) => sharedOf(owner.hostId)?.placedAt : undefined
  ).map((entry) => ({
    ...entry,
    home:
      entry.kind === 'bot' && entry.bot.unreadHomeResult && !entry.home.isUnread
        ? { ...entry.home, isUnread: true }
        : entry.home,
    id: botSidebarEntryKey(entry.kind === 'bot' ? entry.bot : entry.group)
  }))
}

export function useHostKeyedBotSidebarEntries(
  bots: readonly Bot[],
  groups: readonly BotGroup[],
  workspaces: readonly FolderWorkspace[]
): BotSidebarEntry<Bot, BotGroup, FolderWorkspace>[] {
  const sharedHosts = useSharedBotHosts()
  return useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, workspaces, sharedHosts),
    [bots, groups, workspaces, sharedHosts]
  )
}

/** Keys of bot and bot group entries currently owned by another window. */
export function poppedOutBotEntryKeys(
  entries: readonly BotSidebarEntry<
    { hostId: ExecutionHostId },
    { hostId: ExecutionHostId },
    Pick<FolderWorkspace, 'id'>
  >[],
  ownershipIndex: WindowOwnershipLookup
): Set<string> {
  return new Set(
    entries.flatMap((entry) =>
      getSidebarWorkspaceMarkerWindowKey(
        folderWorkspaceKey(entry.home.id),
        entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId,
        ownershipIndex
      ) !== null
        ? [entry.id]
        : []
    )
  )
}
