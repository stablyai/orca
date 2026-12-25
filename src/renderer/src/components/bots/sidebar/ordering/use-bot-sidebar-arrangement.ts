import { useMemo, useState } from 'react'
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
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import {
  canHidePoppedOut,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useUnownedBotHomeFeedActivityFlags } from '../../home-chat/bot-feed-home-status'
import {
  useBotStoreInstallations,
  useBotLineageChildren,
  useStampedBotWorktrees,
  workerStampsFor,
  useBotWorkerWorkspaceStatuses
} from '../../work/use-bot-worker-statuses'
import { useBotsStatusWorkers } from '@/lib/bot-own-work'
import type { BotRef } from '@/lib/bot-hosts'
import { useOrderHeldWhileEngaged } from '@/components/sidebar/worktree-list/listing/use-order-hold'
import { getBotWorkerWorktrees } from '../../../../../../shared/bots/workspaces/bot-homes'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  rankWorktreeStatus,
  type WorktreeStatus
} from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  botPreviewFacts,
  botPreviewSignal,
  type BotPreviewSignal
} from '../../../../../../shared/bots/sidebar/bot-collapsed-preview'
import { botGroupStatus } from '../../../../../../shared/bots/groups/bot-group-status'
import {
  arrangeBotSidebarEntries,
  withoutPoppedOutBots,
  withoutSharedBots
} from '../../../../../../shared/bots/sidebar/bot-sidebar-view'
import { filterBotSidebarEntriesByHost } from '../../../../../../shared/bots/sidebar/bot-sidebar-host-filter'
import {
  isSharedBotHost,
  useSharedBotHosts
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { BotSidebarEntry } from '../../../../../../shared/bots/sidebar/bot-sidebar-entries'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export type BotHomeWorkerInput = { home: FolderWorkspace; bot: BotRef | null }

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
  homes: readonly BotHomeWorkerInput[],
  botCount: number
): BotHomeWorkersEntry[] {
  const childrenByParent = useBotLineageChildren(homes.length > 0)
  const stampedRows = useStampedBotWorktrees(botCount > 0)
  const installations = useBotStoreInstallations(homes, ({ bot }) => bot?.hostId)
  const workersByHome = useMemo(
    () =>
      homes.map(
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
      ),
    [homes, childrenByParent, stampedRows, installations]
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

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>
type GroupEntry = Extract<Entry, { kind: 'group' }>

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
  const roomStatuses = useAppStore(
    useShallow((s) =>
      view.sortBy === 'smart' && groups.length > 0
        ? selectRoomStatuses(s, groups)
        : NO_ROOM_STATUSES
    )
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
