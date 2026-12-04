import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  NO_ACTIVITY_STAMPS,
  selectActivityStampsFor,
  selectWorkspaceLastActivityAt
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { useBotWorkerWorkspaceStatuses } from './use-bot-worker-statuses'
import { useBotsStatusWorkers } from '@/lib/bot-own-work'
import type { BotRef } from '@/lib/bot-hosts'
import { useOrderHeldWhileEngaged } from '@/components/sidebar/worktree-list/listing/use-order-hold'
import { getFolderWorkspaceChildWorktrees } from '../../../../shared/folder-workspace-child-worktrees'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  botPreviewSignal,
  botStatusNeedsAttention,
  type BotPreviewFacts
} from '../../../../shared/bots/bot-collapsed-preview'
import { arrangeBotSidebarEntries } from '../../../../shared/bots/bot-sidebar-view'
import {
  buildBotSidebarSquadRows,
  type BotSidebarSquadDisplayRow
} from '../../../../shared/bots/bot-squad-layout'
import { filterBotSidebarEntriesForHostsAndSharing } from '../../../../shared/bots/bot-sidebar-host-filter'
import {
  isSharedBotHost,
  useSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { BotSidebarEntry } from '../../../../shared/bots/bot-sidebar-entries'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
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
  const workersByHome = useMemo(
    () =>
      homes.map(
        ({ home }) =>
          getFolderWorkspaceChildWorktrees(getFolderWorkspaceHostIdentity(home), childrenByParent)
            .childWorktrees
      ),
    [homes, childrenByParent]
  )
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
  const workerStatuses = useBotWorkerWorkspaceStatuses(workerIds)
  return useMemo(
    () =>
      homes.map(({ home }, index) => ({
        own: own.get(folderWorkspaceKey(home.id)) ?? 'inactive',
        workers: statusWorkersByHome[index]!,
        workerStatuses: statusWorkersByHome[index]!.map(
          (worker) => workerStatuses.get(worker.id) ?? 'inactive'
        )
      })),
    [homes, statusWorkersByHome, own, workerStatuses]
  )
}

/** Hide sleeping bots keeps the open bot, as the projects' Hide sleeping keeps the open workspace. */
export function useBotAsleepIds(
  savedFacts: readonly (BotPreviewFacts & { bot: Bot; home: FolderWorkspace })[],
  activeWorkspaceId: string | null,
  homeWorkersByHostIdentity: ReadonlyMap<string, BotHomeWorkersEntry>
): Set<string> {
  return useMemo(
    () =>
      new Set(
        savedFacts
          .filter(
            (fact) =>
              botPreviewSignal(fact) === null &&
              activeWorkspaceId !== folderWorkspaceKey(fact.home.id) &&
              !homeWorkersByHostIdentity
                .get(getFolderWorkspaceHostIdentity(fact.home))
                ?.workers.some((worker) => worker.id === activeWorkspaceId)
          )
          .map((fact) => botSidebarEntryKey(fact.bot))
      ),
    [savedFacts, activeWorkspaceId, homeWorkersByHostIdentity]
  )
}

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

/** The Hosts filter picks among this account's own computers; a shared agent's host is exempt. */
function useSharedBotHostCheck() {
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

/** The Bots section's entries as Bot options list them, held still while the pointer is on the list. */
export function useBotSidebarArrangement(
  entries: readonly Entry[],
  homeWorkers: readonly BotHomeWorkersEntry[],
  asleepIds: ReadonlySet<string>
): Entry[] {
  const view = useAppStore((s) => s.botSidebarView)
  const { isShared } = useSharedBotHostCheck()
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
  const ranked = arrangeBotSidebarEntries(
    filterBotSidebarEntriesForHostsAndSharing(
      entries.map((entry, index) => ({ ...entry, index })),
      visibleHostIds,
      view,
      isShared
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
    }
  ).map(({ id }) => id)
  const shownIds = useOrderHeldWhileEngaged(ranked, view.sortBy, 'bots')
  return useMemo(() => {
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    return shownIds.flatMap((id) => byId.get(id) ?? [])
  }, [entries, shownIds])
}

export type DesktopBotSidebarDisplayRow = BotSidebarSquadDisplayRow<Bot, BotGroup, FolderWorkspace>

/** Arranges bots, group chats, and squads into the virtualized flat sidebar row list. */
export function useBotSidebarSquadRows(
  entries: readonly Entry[],
  homeWorkers: readonly BotHomeWorkersEntry[],
  factsByBotKey: ReadonlyMap<string, BotPreviewFacts>,
  asleepIds: ReadonlySet<string>
): DesktopBotSidebarDisplayRow[] {
  const view = useAppStore((s) => s.botSidebarView)
  const { anyShared, isShared } = useSharedBotHostCheck()
  const visibleHostIds = useAppStore((s) => s.botsVisibleHostIds)
  const squads = useAppStore((s) => s.botSquads)
  const squadFolds = useAppStore((s) => s.botSquadFolds)
  const readsActivity = view.sortBy !== 'manual' && view.sortBy !== 'name'
  const worktreeActivityStamps = useAppStore((s) =>
    readsActivity ? s.worktreeActivityStamps : NO_ACTIVITY_STAMPS
  )
  const folderActivityStamps = useAppStore((s) =>
    readsActivity ? s.folderActivityStamps : NO_ACTIVITY_STAMPS
  )
  const indexById = useMemo(
    () => new Map(entries.map((entry, index) => [entry.id, index])),
    [entries]
  )
  const rankedRows = useMemo(() => {
    const activityStamps = { worktreeActivityStamps, folderActivityStamps }
    const hostEntries = filterBotSidebarEntriesForHostsAndSharing(
      entries,
      visibleHostIds,
      view,
      isShared
    )
    return buildBotSidebarSquadRows({
      entries: hostEntries,
      squads,
      view,
      activityOf: (entry) => {
        const index = indexById.get(entry.id)
        const hw = index !== undefined ? homeWorkers[index] : undefined
        const asleep = asleepIds.has(entry.id)
        if (!hw) {
          return { asleep, needsYou: false, activityAt: 0 }
        }
        return {
          asleep,
          needsYou: [hw.own, ...hw.workerStatuses].some(botStatusNeedsAttention),
          activityAt: Math.max(
            selectWorkspaceLastActivityAt(
              folderActivityStamps,
              entry.home,
              getFolderWorkspaceHostIdentity(entry.home)
            ),
            entry.kind === 'group' ? (entry.group.latest?.at ?? 0) : 0,
            ...hw.workers.map((worker) =>
              selectWorkspaceLastActivityAt(
                selectActivityStampsFor(activityStamps, worker.id),
                worker
              )
            )
          )
        }
      },
      factsOf: (entry) => (entry.kind === 'bot' ? (factsByBotKey.get(entry.id) ?? null) : null),
      isFolded: (squadId) => squadFolds[squadId] === 'folded',
      // A filter that can empty a Squad hides its header; with no such filter an empty Squad stays.
      hideEmptySquads:
        visibleHostIds !== null || view.hideSleepingBots || (anyShared && view.hideSharedBots)
    })
  }, [
    entries,
    visibleHostIds,
    anyShared,
    isShared,
    squads,
    squadFolds,
    view,
    indexById,
    homeWorkers,
    folderActivityStamps,
    worktreeActivityStamps,
    factsByBotKey,
    asleepIds
  ])

  const topLevelIds = useMemo(
    () => rankedRows.filter((row) => row.depth === 0).map((row) => row.id),
    [rankedRows]
  )
  const memberHoldKeys = useMemo(
    () =>
      rankedRows.flatMap((row) =>
        row.kind !== 'squad' && row.depth === 1 ? [`${row.squadId}:${row.id}`] : []
      ),
    [rankedRows]
  )
  const shownTopIds = useOrderHeldWhileEngaged(topLevelIds, view.sortBy, 'bots')
  const shownMemberKeys = useOrderHeldWhileEngaged(memberHoldKeys, view.sortBy, 'bots')

  return useMemo(() => {
    const topById = new Map<string, DesktopBotSidebarDisplayRow>()
    const childrenBySquadId = new Map<string, DesktopBotSidebarDisplayRow[]>()
    const memberKeyOrder = new Map(shownMemberKeys.map((key, index) => [key, index]))
    for (const row of rankedRows) {
      if (row.depth === 0) {
        topById.set(row.id, row)
      } else if (row.squadId) {
        const list = childrenBySquadId.get(row.squadId) ?? []
        list.push(row)
        childrenBySquadId.set(row.squadId, list)
      }
    }
    const ordered: DesktopBotSidebarDisplayRow[] = []
    for (const id of shownTopIds) {
      const top = topById.get(id)
      if (!top) {
        continue
      }
      ordered.push(top)
      if (top.kind === 'squad') {
        const children = childrenBySquadId.get(top.squad.id)
        if (children) {
          children.sort(
            (a, b) =>
              (memberKeyOrder.get(`${top.squad.id}:${a.id}`) ?? 0) -
              (memberKeyOrder.get(`${top.squad.id}:${b.id}`) ?? 0)
          )
          ordered.push(...children)
        }
      }
    }
    return ordered
  }, [rankedRows, shownTopIds, shownMemberKeys])
}
