import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useMemo, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotGroups } from '@/lib/bot-group-list'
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
  type AgentPaneActivityFlags,
  type WorktreeStatus
} from '../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  botPreviewFacts,
  botPreviewSignal,
  type BotPreviewSignal
} from '../../../../shared/bots/bot-collapsed-preview'
import {
  botGroupMemberActivityFlags,
  botGroupStatus
} from '../../../../shared/bots/bot-group-status'
import { rankBotHomeStatus } from '../../../../shared/bots/bot-row-status'
import {
  arrangeBotSidebarEntries,
  withoutPoppedOutBots,
  withoutSharedBots
} from '../../../../shared/bots/bot-sidebar-view'
import { filterBotSidebarEntriesByHost } from '../../../../shared/bots/bot-sidebar-host-filter'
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

const NO_GROUP_MEMBER_FLAGS: ReadonlyMap<string, AgentPaneActivityFlags> = new Map()
const createBotGroupMemberFlagsSelector = () =>
  createAgentStatusEpochSelector(
    (
      state: Pick<AppState, 'agentStatusByPaneKey' | 'agentStatusEpoch'>,
      botKeys: string,
      groups: readonly BotGroup[]
    ) => {
      const now = Date.now()
      const flagsByBot = new Map<string, AgentPaneActivityFlags>()
      for (const entry of botKeys.split('\n')) {
        if (!entry) {
          continue
        }
        const split = entry.indexOf('\0')
        const hostId = entry.slice(0, split)
        const botId = entry.slice(split + 1)
        const flags = botGroupMemberActivityFlags(
          botId,
          groups.filter((group) => group.hostId === hostId),
          state.agentStatusByPaneKey,
          now
        )
        if (flags) {
          flagsByBot.set(entry, flags)
        }
      }
      return flagsByBot
    }
  )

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
  const groups = useBotGroups()
  const botKeys = homes.map(({ bot }) => (bot ? `${bot.hostId}\0${bot.id}` : '')).join('\n')
  const hasGroupBots = groups.length > 0 && homes.some(({ bot }) => bot !== null)
  const [selectGroupMemberFlags] = useState(createBotGroupMemberFlagsSelector)
  const groupMemberFlags = useAppStoreFieldsWhen(
    hasGroupBots,
    ['agentStatusByPaneKey', 'agentStatusEpoch'],
    useShallow((s) => selectGroupMemberFlags(s, botKeys, groups)),
    NO_GROUP_MEMBER_FLAGS
  )
  const own = useWorktreeActivityStatuses(homeIds)
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const feedFlags = useUnownedBotHomeFeedActivityFlags(homes, ownershipSnapshot)
  const workerStatuses = useBotWorkerWorkspaceStatuses(workerIds)
  return useMemo(
    () =>
      homes.map(({ home, bot }, index) => {
        const homeKey = folderWorkspaceKey(home.id)
        const localStatus = own.get(homeKey) ?? 'inactive'
        const flags = feedFlags.get(homeKey)
        const withFeed = flags ? rankWorktreeStatus(localStatus, flags) : localStatus
        const memberFlags = bot ? groupMemberFlags.get(`${bot.hostId}\0${bot.id}`) : undefined
        return {
          own: memberFlags ? rankBotHomeStatus(withFeed, memberFlags) : withFeed,
          workers: statusWorkersByHome[index]!,
          workerStatuses: statusWorkersByHome[index]!.map(
            (worker) => workerStatuses.get(worker.id) ?? 'inactive'
          )
        }
      }),
    [homes, statusWorkersByHome, own, feedFlags, groupMemberFlags, workerStatuses]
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
  options?: { readonly ignoreFilters?: boolean }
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
          entries.map((entry, index) => ({ ...entry, index })),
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
