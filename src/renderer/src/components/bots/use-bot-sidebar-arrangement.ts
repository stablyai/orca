import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useCallback, useMemo, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import {
  NO_ACTIVITY_STAMPS,
  selectActivityStampsFor,
  selectWorkspaceLastActivityAt
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import {
  canHidePoppedOut,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useUnownedBotHomeFeedActivityFlags } from './bot-feed-home-status'
import {
  selectBotStoreInstallationId,
  selectStampedBotWorktrees,
  useBotWorkerWorkspaceStatuses
} from './use-bot-worker-statuses'
import { useBotsStatusWorkers } from '@/lib/bot-own-work'
import type { BotRef } from '@/lib/bot-hosts'
import { useOrderHeldWhileEngaged } from '@/components/sidebar/worktree-list/listing/use-order-hold'
import { getBotWorkerWorktrees } from '../../../../shared/bots/bot-homes'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  rankWorktreeStatus,
  type WorktreeStatus
} from '../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  botPreviewFacts,
  botPreviewSignal,
  type BotPreviewSignal
} from '../../../../shared/bots/bot-collapsed-preview'
import { botGroupStatus } from '../../../../shared/bots/bot-group-status'
import {
  arrangeBotSidebarEntries,
  type BotSidebarEntryActivity,
  withoutPoppedOutBots
} from '../../../../shared/bots/bot-sidebar-view'
import { filterBotSidebarEntriesForHostsAndSharing } from '../../../../shared/bots/bot-sidebar-host-filter'
import {
  isSharedBotHost,
  useSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

export type BotHomeWorkersEntry = {
  own: WorktreeStatus
  /** The reader's own workers (`useBotsStatusWorkers`), whose activity orders it. */
  workers: readonly Worktree[]
  /** Those workers' statuses, which its attention reads. */
  workerStatuses: WorktreeStatus[]
}

/** Each home's own status and its workers' (their root workspaces), in `homes` order; a bot's
 *  workers' statuses are its viewer's own work alone, a group's all of them. */
export function useBotHomeWorkers(
  homes: readonly { home: FolderWorkspace; bot: BotRef | null }[]
): BotHomeWorkersEntry[] {
  const childrenByParent = useAppStoreWithHostStatuses(selectSidebarChildrenByParentIdentity)
  const stampedRows = useAppStore(selectStampedBotWorktrees)
  const installationKey = useAppStoreWithHostStatuses((s, statuses) =>
    homes
      .map(({ bot }) => (bot ? (selectBotStoreInstallationId(s, statuses, bot.hostId) ?? '') : ''))
      .join('\n')
  )
  const workersByHome = useMemo(() => {
    const installationIds = installationKey.split('\n')
    return homes.map(
      ({ home, bot }, index) =>
        getBotWorkerWorktrees(
          home,
          childrenByParent,
          bot
            ? {
                rows: stampedRows,
                owner: {
                  botId: bot.id,
                  hostId: bot.hostId,
                  installationId: installationIds[index] || undefined
                }
              }
            : undefined
        ).childWorktrees
    )
  }, [homes, childrenByParent, stampedRows, installationKey])
  const statusInputs = useMemo(
    () => homes.map(({ bot }, index) => ({ bot, workers: workersByHome[index]! })),
    [homes, workersByHome]
  )
  const statusWorkersByHome = useBotsStatusWorkers(statusInputs)
  const homeIds = useMemo(() => homes.map(({ home }) => folderWorkspaceKey(home.id)), [homes])
  const workerIds = useMemo(
    () => statusWorkersByHome.flatMap((workers) => workers.map((worker) => worker.id)),
    [statusWorkersByHome]
  )
  const own = useWorktreeActivityStatuses(homeIds)
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const feedFlags = useUnownedBotHomeFeedActivityFlags(homes, ownershipSnapshot)
  const workerStatuses = useBotWorkerWorkspaceStatuses(workerIds)
  return useMemo(
    () =>
      homes.map(({ home }, index) => {
        const homeKey = folderWorkspaceKey(home.id)
        const localStatus = own.get(homeKey) ?? 'inactive'
        const flags = feedFlags.get(homeKey)
        return {
          own: flags ? rankWorktreeStatus(localStatus, flags) : localStatus,
          workers: statusWorkersByHome[index]!,
          workerStatuses: statusWorkersByHome[index]!.map(
            (worker) => workerStatuses.get(worker.id) ?? 'inactive'
          )
        }
      }),
    [homes, statusWorkersByHome, own, feedFlags, workerStatuses]
  )
}

export type DesktopBotSidebarEntry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>
type Entry = DesktopBotSidebarEntry
type GroupEntry = Extract<Entry, { kind: 'group' }>

/** The Hosts filter picks among this account's own computers; a shared agent's host is exempt. */
export function useSharedBotHostCheck() {
  // Key off the whole list, not just "any": a share joining or leaving re-arranges the list even
  // while another shared host keeps anyShared true.
  const sharedHosts = useSharedBotHosts()
  const anyShared = sharedHosts.length > 0
  const isShared = useCallback(
    (hostId: ExecutionHostId) => sharedHosts.length > 0 && isSharedBotHost(hostId),
    [sharedHosts]
  )
  return { anyShared, isShared }
}

type RoomStatus = NonNullable<ReturnType<typeof botGroupStatus>>
const NO_ROOM_STATUSES: ReadonlyMap<string, RoomStatus> = new Map()
const createRoomStatusesSelector = () =>
  createAgentStatusEpochSelector((state: AppState, groups: readonly GroupEntry[]) => {
    const now = Date.now()
    const statuses = new Map<string, RoomStatus>()
    for (const { id, group } of groups) {
      const status = botGroupStatus(group, state.agentStatusByPaneKey, now)
      if (status) {
        statuses.set(id, status)
      }
    }
    return statuses
  })

export type BotSidebarActivityOf = (entry: Entry) => BotSidebarEntryActivity

export function useBotSidebarActivity(
  entries: readonly Entry[],
  homeWorkers: readonly BotHomeWorkersEntry[],
  asleepIds: ReadonlySet<string>,
  sortSignals: ReadonlyMap<string, BotPreviewSignal>
): BotSidebarActivityOf {
  const sortBy = useAppStoreKey('botSidebarView', (view) => view.sortBy)
  // Why gated: empty lists and Manual/Name order read no activity, so stamps must not rerank them.
  const readsActivity = entries.length > 0 && sortBy !== 'manual' && sortBy !== 'name'
  const readsWorktreeActivity =
    readsActivity && homeWorkers.some((entry) => entry.workers.length > 0)
  const worktreeActivityStamps = useAppStoreKey(
    'worktreeActivityStamps',
    (worktreeActivityStamps) =>
      readsWorktreeActivity ? worktreeActivityStamps : NO_ACTIVITY_STAMPS
  )
  const folderActivityStamps = useAppStoreKey('folderActivityStamps', (folderActivityStamps) =>
    readsActivity ? folderActivityStamps : NO_ACTIVITY_STAMPS
  )
  // A group's row dot is its room members' turns, which its home's status doesn't hold. Compared
  // shallowly, so another agent's turn doesn't re-render the section.
  const groups = useMemo(
    () => entries.flatMap((entry) => (entry.kind === 'group' ? [entry] : [])),
    [entries]
  )
  const [selectRoomStatuses] = useState(createRoomStatusesSelector)
  const roomStatuses = useAppStore(
    useShallow((s) =>
      sortBy === 'smart' && groups.length > 0 ? selectRoomStatuses(s, groups) : NO_ROOM_STATUSES
    )
  )
  const indexById = useMemo(
    () => new Map(entries.map((entry, index) => [entry.id, index])),
    [entries]
  )
  return useCallback(
    (entry) => {
      const { own, workers, workerStatuses } = homeWorkers[indexById.get(entry.id)!]!
      const room = roomStatuses.get(entry.id)
      const activityStamps = { worktreeActivityStamps, folderActivityStamps }
      return {
        asleep: asleepIds.has(entry.id),
        signal:
          entry.kind === 'bot'
            ? (sortSignals.get(entry.id) ?? null)
            : botPreviewSignal(
                botPreviewFacts({
                  own,
                  workspaces: room ? [...workerStatuses, room] : workerStatuses,
                  homeUnread: entry.home.isUnread,
                  paused: false
                })
              ),
        activityAt: Math.max(
          selectWorkspaceLastActivityAt(
            folderActivityStamps,
            entry.home,
            getFolderWorkspaceHostIdentity(entry.home)
          ),
          entry.kind === 'group' ? (entry.group.latest?.at ?? 0) : 0,
          ...workers.map((worker) =>
            selectWorkspaceLastActivityAt(
              selectActivityStampsFor(activityStamps, worker.id),
              worker
            )
          )
        )
      }
    },
    [
      homeWorkers,
      indexById,
      roomStatuses,
      asleepIds,
      sortSignals,
      worktreeActivityStamps,
      folderActivityStamps
    ]
  )
}

/** The Bots section's entries as Bot options list them, held still while the pointer is on the list. */
export function useBotSidebarArrangement(
  entries: readonly Entry[],
  activityOf: BotSidebarActivityOf,
  poppedOutIds: ReadonlySet<string>,
  ignoreFilters: boolean
): Entry[] {
  const savedView = useAppStoreKey('botSidebarView')
  const view = ignoreFilters
    ? { ...savedView, hideSleepingBots: false, hideSharedBots: false, hidePoppedOutBots: false }
    : savedView
  const { isShared } = useSharedBotHostCheck()
  const visibleHostIds = useAppStoreKey('botsVisibleHostIds')
  const ranked = arrangeBotSidebarEntries(
    withoutPoppedOutBots(
      filterBotSidebarEntriesForHostsAndSharing(
        entries,
        ignoreFilters ? null : visibleHostIds,
        view,
        isShared
      ),
      canHidePoppedOut() ? view : { ...view, hidePoppedOutBots: false },
      (entry) => poppedOutIds.has(entry.id)
    ),
    view,
    activityOf
  ).map(({ id }) => id)
  const shownIds = useOrderHeldWhileEngaged(ranked, view.sortBy, 'bots')
  return useMemo(() => {
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    return shownIds.flatMap((id) => byId.get(id) ?? [])
  }, [entries, shownIds])
}
