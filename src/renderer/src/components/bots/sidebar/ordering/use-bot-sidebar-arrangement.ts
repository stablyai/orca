import { useMemo, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { createAgentStatusEpochSelector } from '@/lib/agent-status/evidence/agent-status-epoch-selector'
import {
  NO_ACTIVITY_STAMPS,
  selectActivityStampsFor,
  selectWorkspaceLastActivityAt
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import {
  canHidePoppedOut,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  useBotStoreInstallations,
  useBotLineageChildren,
  useStampedBotWorktrees,
  workerStampsFor,
  useLiveWorkspaceStatuses
} from '../../work/use-bot-worker-statuses'
import { useBotsWorkersElsewhere } from '../../work/use-bot-workers-elsewhere'
import { useAllBotOthersWorkPaneKeys, useBotsStatusWorkers } from '@/lib/bot-own-work'
import { useOrderHeldWhileEngaged } from '@/components/sidebar/worktree-list/listing/use-order-hold'
import { getBotWorkerWorktrees } from '#shared/bots/workspaces/bot-homes'
import {
  partitionBotAndGroupWorkers,
  type BotGroupPartitionedWorkers
} from '#shared/bots/sidebar/bot-group-workers'
import { getFolderWorkspaceHostIdentity } from '#shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'
import {
  rankWorktreeStatus,
  type WorktreeStatus
} from '#shared/worktree/row-display/worktree-status-rollup'
import {
  botPreviewFacts,
  botPreviewSignal,
  type BotPreviewSignal
} from '#shared/bots/sidebar/bot-collapsed-preview'
import {
  botHomeFeedKey,
  useUnownedBotHomeFeedActivityFlags
} from '../../home-chat/bot-feed-home-status'
import { createWaitingPanesSelector, NO_WAITING_PANES } from '../../chats/bot-waiting-panes'
import { botGroupStatus } from '#shared/bots/groups/bot-group-status'
import {
  countLiveBotWorkspaces,
  type BotWorkspaceLiveCounts
} from '#shared/bots/sidebar/bot-sidebar-workspaces'
import {
  arrangeBotSidebarEntries,
  withoutPoppedOutBots,
  withoutSharedBots,
  type BotGroupWorkersUnder
} from '#shared/bots/sidebar/bot-sidebar-view'
import { filterBotSidebarEntriesByHost } from '#shared/bots/sidebar/bot-sidebar-host-filter'
import {
  isSharedBotHost,
  useSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { BotSidebarEntry } from '#shared/bots/sidebar/bot-sidebar-entries'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type BotHomeWorkerInput = {
  entryKey?: string
  home: FolderWorkspace
  bot: Bot | null
  group?: BotGroup | null
}

export type BotHomeWorkerGroupRouting = {
  allBotEntries: readonly { entryKey: string; bot: Bot; home: FolderWorkspace }[]
  visibleGroupEntryKeys: ReadonlySet<string>
  placement: BotGroupWorkersUnder
}

export type BotHomeWorkersEntry = {
  own: WorktreeStatus
  /** The reader's own workers (`useBotsStatusWorkers`), whose activity orders it. */
  workers: readonly Worktree[]
  /** Partitioned workers for a group entry when group workers are listed under groups. */
  groupWorkers?: BotGroupPartitionedWorkers<Bot>
  /** The statuses of those workers and of `elsewhere`, which its attention reads. */
  workerStatuses: WorktreeStatus[]
  /** An unpaused bot's workers in workspaces that aren't its own (`useBotsWorkersElsewhere`). */
  elsewhere: BotWorkspaceLiveCounts
  /** Waiting pane keys. A title-only permission has no known pane. */
  asks: readonly (string | null)[]
}

// Equal counts are one object, so a memoized row keeps its props when another bot's count changes.
const elsewhereCounts = new Map<string, BotWorkspaceLiveCounts>()
function countElsewhere(statuses: readonly WorktreeStatus[]): BotWorkspaceLiveCounts {
  const counts = countLiveBotWorkspaces(statuses)
  const key = `${counts.permission}/${counts.working}`
  const known = elsewhereCounts.get(key)
  if (known) {
    return known
  }
  elsewhereCounts.set(key, counts)
  return counts
}

const EMPTY_GROUP_PARTITION: BotGroupPartitionedWorkers<Bot> = {
  childWorktrees: [],
  lineageChildrenByParentIdentity: new Map(),
  ownerBotByIdentity: new Map()
}

/** Each home's own status and its workers' (their root workspaces), in `homes` order; a bot's
 *  workers' statuses are its viewer's own work alone, a group's all of them. */
export function useBotHomeWorkers(
  homes: readonly BotHomeWorkerInput[],
  groupRouting?: BotHomeWorkerGroupRouting
): BotHomeWorkersEntry[] {
  const childrenByParent = useBotLineageChildren(homes.length > 0)
  const hasGroupRouting =
    groupRouting !== undefined &&
    groupRouting.placement === 'group' &&
    groupRouting.visibleGroupEntryKeys.size > 0
  const stampedRows = useStampedBotWorktrees(
    homes.some(({ bot }) => bot !== null) || hasGroupRouting
  )
  const hostRows = useMemo(
    () =>
      hasGroupRouting && groupRouting
        ? [
            ...homes.flatMap(({ bot, group }) =>
              bot ? [bot.hostId] : group ? [group.hostId] : []
            ),
            ...groupRouting.allBotEntries.map(({ bot }) => bot.hostId)
          ]
        : homes.flatMap(({ bot }) => (bot ? [bot.hostId] : [])),
    [homes, hasGroupRouting, groupRouting]
  )
  const installations = useBotStoreInstallations(hostRows, (hostId) => hostId)
  const { workersByHome, groupWorkersByHome } = useMemo(() => {
    if (hasGroupRouting && groupRouting) {
      const visibleGroups = homes.flatMap(({ entryKey, home, group }) =>
        entryKey && group && groupRouting.visibleGroupEntryKeys.has(entryKey)
          ? [{ entryKey, group, home, installationId: installations.get(group.hostId) }]
          : []
      )
      const partitioned = partitionBotAndGroupWorkers({
        bots: groupRouting.allBotEntries.map(({ entryKey, bot, home }) => ({
          entryKey,
          bot,
          home,
          installationId: installations.get(bot.hostId)
        })),
        groups: visibleGroups,
        childrenByParentIdentity: childrenByParent,
        stampedRows,
        placement: groupRouting.placement
      })
      const groupWorkers = homes.map(({ entryKey, group }) =>
        entryKey && group
          ? (partitioned.byGroupEntryKey.get(entryKey) ?? EMPTY_GROUP_PARTITION)
          : undefined
      )
      const workers = homes.map(({ entryKey, home, bot, group }, index) => {
        if (bot && entryKey) {
          return partitioned.byBotEntryKey.get(entryKey)?.childWorktrees ?? []
        }
        if (group) {
          return groupWorkers[index]?.childWorktrees ?? []
        }
        return getBotWorkerWorktrees(home, childrenByParent).childWorktrees
      })
      return { workersByHome: workers, groupWorkersByHome: groupWorkers }
    }
    const workers = homes.map(
      ({ home, bot }) =>
        getBotWorkerWorktrees(
          home,
          childrenByParent,
          bot
            ? workerStampsFor(stampedRows, {
                botId: bot.id,
                hostId: bot.hostId,
                installationId: installations.get(bot.hostId)
              })
            : undefined
        ).childWorktrees
    )
    return {
      workersByHome: workers,
      groupWorkersByHome: homes.map(({ group }) => (group ? EMPTY_GROUP_PARTITION : undefined))
    }
  }, [homes, hasGroupRouting, groupRouting, childrenByParent, stampedRows, installations])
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
  const others = useAllBotOthersWorkPaneKeys()
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const feedFlags = useUnownedBotHomeFeedActivityFlags(homes, ownershipSnapshot)
  const workerStatuses = useLiveWorkspaceStatuses(workerIds)
  const elsewhereByHome = useBotsWorkersElsewhere(homes, statusWorkersByHome)
  // Only a workspace whose status asks can hold a waiting pane.
  const askIds = useMemo(
    () =>
      new Set([
        ...homeIds.filter((id) => own.get(id) === 'permission'),
        ...workerIds.filter((id) => workerStatuses.get(id) === 'permission')
      ]),
    [homeIds, own, workerIds, workerStatuses]
  )
  const [selectWaitingPanes] = useState(createWaitingPanesSelector)
  const waitingPanes = useAppStoreFieldsWhen(
    askIds.size > 0,
    ['agentStatusByPaneKey', 'agentStatusEpoch'],
    (state) => selectWaitingPanes(state, askIds),
    NO_WAITING_PANES
  )
  return useMemo(() => {
    // A permission title can ask even without a waiting pane.
    const collectAsks = (asks: (string | null)[], id: string, moved?: readonly string[]) => {
      const local = waitingPanes.get(id)
      if (!local && !moved?.length) {
        asks.push(null)
        return
      }
      const panes = local && moved?.length ? new Set([...local, ...moved]) : (local ?? moved!)
      for (const pane of panes) {
        if (!others.has(pane)) {
          asks.push(pane)
        }
      }
    }
    return homes.map(({ home, bot }, index) => {
      const homeKey = folderWorkspaceKey(home.id)
      const localStatus = own.get(homeKey) ?? 'inactive'
      const flags = bot ? feedFlags.get(botHomeFeedKey(bot.hostId, homeKey)) : undefined
      const ownStatus = flags ? rankWorktreeStatus(localStatus, flags) : localStatus
      const workers = statusWorkersByHome[index]!
      const asks: (string | null)[] = []
      if (ownStatus === 'permission') {
        collectAsks(asks, homeKey, flags?.waiting)
      }
      // Two hosts can list the same worker ID.
      let counted: Set<string> | undefined
      const workerStates: WorktreeStatus[] = []
      for (const { id } of workers) {
        const status = workerStatuses.get(id) ?? 'inactive'
        workerStates.push(status)
        if (status === 'permission' && !counted?.has(id)) {
          if (!counted) {
            counted = new Set()
          }
          counted.add(id)
          collectAsks(asks, id)
        }
      }
      const elsewhere = bot?.paused ? [] : elsewhereByHome[index]!
      const elsewhereStatuses = elsewhere.map((worker) => worker.status)
      workerStates.push(...elsewhereStatuses)
      asks.push(...elsewhere.filter((w) => w.status === 'permission').map((w) => w.paneKey))
      return {
        own: ownStatus,
        workers,
        ...(groupWorkersByHome[index] ? { groupWorkers: groupWorkersByHome[index] } : {}),
        workerStatuses: workerStates,
        elsewhere: countElsewhere(elsewhereStatuses),
        asks
      }
    })
  }, [
    homes,
    groupWorkersByHome,
    statusWorkersByHome,
    own,
    feedFlags,
    workerStatuses,
    waitingPanes,
    others,
    elsewhereByHome
  ])
}

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>
type GroupEntry = Extract<Entry, { kind: 'group' }>

type RoomStatus = NonNullable<ReturnType<typeof botGroupStatus>>
const NO_ROOM_STATUSES: ReadonlyMap<string, RoomStatus> = new Map()
const createRoomStatusesSelector = () =>
  createAgentStatusEpochSelector(
    (
      state: Pick<AppState, 'agentStatusByPaneKey' | 'agentStatusEpoch'>,
      groups: readonly GroupEntry[]
    ) => {
      const now = Date.now()
      const statuses = new Map<string, RoomStatus>()
      for (const { id, group } of groups) {
        const status = botGroupStatus(group, state.agentStatusByPaneKey, now)
        if (status) {
          statuses.set(id, status)
        }
      }
      return statuses
    }
  )

/** The Bots section's entries as Bot options list them, held still while the pointer is on the list.
 *  `sortSignals` is each bot's Agent Activity rank: what its row shows, so a down host ranks quiet. */
export function useBotSidebarArrangement(
  entries: readonly Entry[],
  homeWorkers: readonly BotHomeWorkersEntry[],
  asleepIds: ReadonlySet<string>,
  sortSignals: ReadonlyMap<string, BotPreviewSignal>,
  poppedOutIds?: ReadonlySet<string>,
  options?: { readonly ignoreFilters?: boolean; readonly pinned?: ReadonlySet<string> }
): Entry[] {
  const ignoreFilters = options?.ignoreFilters === true
  const view = useAppStoreKey('botSidebarView')
  // Read so a share coming or going re-arranges the list.
  const anyShared = useSharedBotHosts().length > 0
  const visibleHostIds = useAppStoreKey('botsVisibleHostIds')
  const canHide = !ignoreFilters && canHidePoppedOut()
  // The Hosts filter picks among this account's own computers; a shared agent is never filtered by it.
  const isShared = (hostId: ExecutionHostId): boolean => anyShared && isSharedBotHost(hostId)
  const effectiveView = ignoreFilters
    ? {
        ...view,
        hideSleepingBots: false,
        hideSharedBots: false,
        hidePoppedOutBots: false
      }
    : view
  const effectiveVisibleHostIds = ignoreFilters ? null : visibleHostIds
  // Why gated: empty lists and Manual/Name order read no activity, so stamps must not rerank them.
  const readsActivity = entries.length > 0 && view.sortBy !== 'manual' && view.sortBy !== 'name'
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
  const roomStatuses = useAppStoreFieldsWhen(
    view.sortBy === 'smart' && groups.length > 0,
    ['agentStatusByPaneKey', 'agentStatusEpoch'],
    useShallow((state) => selectRoomStatuses(state, groups)),
    NO_ROOM_STATUSES
  )
  const activityStamps = { worktreeActivityStamps, folderActivityStamps }
  const ranked = arrangeBotSidebarEntries(
    withoutPoppedOutBots(
      withoutSharedBots(
        filterBotSidebarEntriesByHost(
          // A pinned bot outlasts Hide paused. Only ids leave these copies.
          entries.map((entry, index) =>
            entry.kind === 'bot' && options?.pinned?.has(entry.id)
              ? { ...entry, index, bot: { ...entry.bot, paused: false } }
              : { ...entry, index }
          ),
          effectiveVisibleHostIds,
          isShared
        ),
        effectiveView,
        (entry) => entry.kind === 'bot' && isShared(entry.bot.hostId)
      ),
      canHide ? effectiveView : { ...effectiveView, hidePoppedOutBots: false },
      (entry) => poppedOutIds?.has(entry.id) === true
    ),
    effectiveView,
    ({ index, ...entry }) => {
      const { own, workers, workerStatuses } = homeWorkers[index]!
      const room = roomStatuses.get(entry.id)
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
    }
  ).map(({ id }) => id)
  const shownIds = useOrderHeldWhileEngaged(ranked, view.sortBy, 'bots')
  return useMemo(() => {
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    return shownIds.flatMap((id) => byId.get(id) ?? [])
  }, [entries, shownIds])
}
