import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  NO_ACTIVITY_STAMPS,
  selectActivityStampsFor,
  selectWorkspaceLastActivityAt
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { useBotWorkerWorkspaceStatuses } from './use-bot-worker-statuses'
import { useOrderHeldWhileEngaged } from '@/components/sidebar/worktree-list/listing/use-order-hold'
import { getFolderWorkspaceChildWorktrees } from '../../../../shared/folder-workspace-child-worktrees'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { botStatusNeedsAttention } from '../../../../shared/bots/bot-collapsed-preview'
import { arrangeBotSidebarEntries } from '../../../../shared/bots/bot-sidebar-view'
import { filterBotSidebarEntriesByHost } from '../../../../shared/bots/bot-sidebar-host-filter'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'

export type BotHomeWorkersEntry = {
  own: WorktreeStatus
  workers: Worktree[]
  workerStatuses: WorktreeStatus[]
}

/** Each home's own status and its workers' (their root workspaces), in `homes` order. */
export function useBotHomeWorkers(homes: readonly FolderWorkspace[]): BotHomeWorkersEntry[] {
  const childrenByParent = useAppStoreWithHostStatuses(selectSidebarChildrenByParentIdentity)
  const workersByHome = useMemo(
    () =>
      homes.map(
        (home) =>
          getFolderWorkspaceChildWorktrees(getFolderWorkspaceHostIdentity(home), childrenByParent)
            .childWorktrees
      ),
    [homes, childrenByParent]
  )
  const homeIds = useMemo(() => homes.map((home) => folderWorkspaceKey(home.id)), [homes])
  const workerIds = useMemo(
    () => workersByHome.flatMap((workers) => workers.map((worker) => worker.id)),
    [workersByHome]
  )
  const own = useWorktreeActivityStatuses(homeIds)
  const workerStatuses = useBotWorkerWorkspaceStatuses(workerIds)
  return useMemo(
    () =>
      homes.map((home, index) => ({
        own: own.get(folderWorkspaceKey(home.id)) ?? 'inactive',
        workers: workersByHome[index]!,
        workerStatuses: workersByHome[index]!.map(
          (worker) => workerStatuses.get(worker.id) ?? 'inactive'
        )
      })),
    [homes, workersByHome, own, workerStatuses]
  )
}

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

/** The Bots section's entries as Bot options list them, held still while the pointer is on the list. */
export function useBotSidebarArrangement(
  entries: readonly Entry[],
  homeWorkers: readonly BotHomeWorkersEntry[],
  asleepIds: ReadonlySet<string>
): Entry[] {
  const view = useAppStore((s) => s.botSidebarView)
  const visibleHostIds = useAppStore((s) => s.botsVisibleHostIds)
  // Why gated: Manual and Name order read no activity, so stamps must not rerank them.
  const readsActivity = view.sortBy !== 'manual' && view.sortBy !== 'name'
  const worktreeActivityStamps = useAppStore((s) =>
    readsActivity ? s.worktreeActivityStamps : NO_ACTIVITY_STAMPS
  )
  const folderActivityStamps = useAppStore((s) =>
    readsActivity ? s.folderActivityStamps : NO_ACTIVITY_STAMPS
  )
  const activityStamps = { worktreeActivityStamps, folderActivityStamps }
  const pinnedIds = new Set(view.pinnedBotIds ?? [])
  const ranked = arrangeBotSidebarEntries(
    filterBotSidebarEntriesByHost(
      entries.map((entry, index) => ({ ...entry, index })),
      visibleHostIds
    ),
    view,
    ({ index, ...entry }) => {
      const { own, workers, workerStatuses } = homeWorkers[index]!
      return {
        asleep: asleepIds.has(entry.id),
        needsYou: [own, ...workerStatuses].some(botStatusNeedsAttention),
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
    pinnedIds.size > 0 ? (entry) => pinnedIds.has(entry.id) : undefined
  ).map(({ id }) => id)
  const shownIds = useOrderHeldWhileEngaged(ranked, view.sortBy, 'bots')
  return useMemo(() => {
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    return shownIds.flatMap((id) => byId.get(id) ?? [])
  }, [entries, shownIds])
}
