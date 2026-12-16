import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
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
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { useWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { selectLiveAgentStatusEntriesForWorktree } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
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
import { useBotsOwnChats, useBotsStatusWorkers } from '@/lib/bot-own-work'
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
import { botGroupRoomMembers } from '../../../../shared/bots/bot-group'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import { agentStatusAuthorityObservedAt } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { BotRowLineChat } from '../../../../shared/bots/bot-row-line'
import {
  arrangeBotSidebarEntries,
  botSidebarActivityAt,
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
  /** The bot's own side chats, whose turns date it for Recent; undefined for a group. */
  ownChats?: readonly BotRowLineChat[]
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
  const ownChatsByHome = useBotsOwnChats(statusInputs)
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
          ),
          ownChats: ownChatsByHome[index]
        }
      }),
    [homes, statusWorkersByHome, ownChatsByHome, own, feedFlags, workerStatuses]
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

type BotActivityInput = {
  id: string
  /** Pane keys of the bot's own chats (Home, threads, side chats), or a group's room sessions. */
  paneKeys: readonly string[]
  /** A group's newest room post, which dates its home even with no member status row left. */
  latestAt: number
  workerIds: readonly string[]
}

type BotActivityTimes = { homeAt: number; workerAts: readonly number[] }
const NO_BOT_ACTIVITY: ReadonlyMap<string, BotActivityTimes> = new Map()

/** When a status row last said the bot did something, on the evidence clock a reconnect cannot
 *  restamp. A session boundary (connect/resume/clear) is not a turn, so only a kept turn end counts. */
function agentEntryActivityAt(entry: AgentStatusEntry): number {
  if (entry.sessionBoundary && entry.state === 'done') {
    return entry.turnEndedAt ?? 0
  }
  return Math.max(entry.turnEndedAt ?? 0, agentStatusAuthorityObservedAt(entry))
}

/** Each entry's newest known bot event at home and in each worker workspace, by entry id. */
const createBotActivitySelector = () =>
  createAgentStatusEpochSelector((state: AppState, inputs: readonly BotActivityInput[]) => {
    const times = new Map<string, BotActivityTimes>()
    for (const input of inputs) {
      let homeAt = input.latestAt
      for (const paneKey of input.paneKeys) {
        const entry = state.agentStatusByPaneKey.get(paneKey)
        if (entry) {
          homeAt = Math.max(homeAt, agentEntryActivityAt(entry))
        }
      }
      times.set(input.id, {
        homeAt,
        workerAts: input.workerIds.map((workerId) =>
          selectLiveAgentStatusEntriesForWorktree(state, workerId).reduce(
            (newest, entry) => Math.max(newest, agentEntryActivityAt(entry)),
            0
          )
        )
      })
    }
    return times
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
  // Recent and Agent Activity date a row by its bot events where they are known (its chats' and
  // workers' status rows, a group's latest post), not by workspace stamps a non-bot change moved.
  const activityInputs = useMemo<BotActivityInput[]>(() => {
    if (!readsActivity) {
      return []
    }
    return entries.map((entry, index) => ({
      id: entry.id,
      paneKeys:
        entry.kind === 'bot'
          ? [
              ...(entry.bot.chatSessionId ? [chatPaneKey(entry.bot.chatSessionId)] : []),
              ...(entry.home.externalConversations ?? []).map((link) => link.paneKey),
              ...(homeWorkers[index]?.ownChats ?? []).map((chat) => chat.paneKey)
            ]
          : botGroupRoomMembers(entry.group)
              .flat()
              .map((member) => chatPaneKey(member.sessionId)),
      latestAt: entry.kind === 'group' ? (entry.group.latest?.at ?? 0) : 0,
      workerIds: homeWorkers[index]?.workers.map((worker) => worker.id) ?? []
    }))
  }, [entries, homeWorkers, readsActivity])
  const [selectBotActivity] = useState(createBotActivitySelector)
  const botActivity = useAppStore(
    useShallow((s) => (readsActivity ? selectBotActivity(s, activityInputs) : NO_BOT_ACTIVITY))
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
        activityAt: botSidebarActivityAt([
          {
            botActivityAt: botActivity.get(entry.id)?.homeAt ?? 0,
            workspaceActivityAt: selectWorkspaceLastActivityAt(
              folderActivityStamps,
              entry.home,
              getFolderWorkspaceHostIdentity(entry.home)
            )
          },
          ...workers.map((worker, workerIndex) => ({
            botActivityAt: botActivity.get(entry.id)?.workerAts[workerIndex] ?? 0,
            workspaceActivityAt: selectWorkspaceLastActivityAt(
              selectActivityStampsFor(activityStamps, worker.id),
              worker
            )
          }))
        ])
      }
    }
  ).map(({ id }) => id)
  const shownIds = useOrderHeldWhileEngaged(ranked, view.sortBy, 'bots')
  return useMemo(() => {
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    return shownIds.flatMap((id) => byId.get(id) ?? [])
  }, [entries, shownIds])
}
