import { useCallback, useMemo } from 'react'
import {
  useAppStateView,
  useAppViewExternalStore,
  type AppStateView
} from '@/store/retained-views/app-state-view'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { botHostTarget } from '@/lib/bot-hosts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { botHomeFeedAgentStatusEntries } from './home-chat/bot-feed-home-status-projection'
import { isConfirmedWorking } from './folder-filter-state'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'

/** What a folder's bots are doing inside their homes, for the folder row's dot, spinner and bell
 *  badges. All three read the pane keys the agent-status projection lists for each home (the same
 *  source `useBotHomeStatus` reads) and the unread-completion markers keyed by the same pane keys:
 *  `sessions` are live rows in state `working`, `runningBots` are the bots with at least one of
 *  them (one per bot, main chat included), and `doneUnread` are rows in state `done` that still
 *  carry a marker. A row restored across a host restart (`restoredUnconfirmed: true`) is not a
 *  live working row — the projection's activity flags skip it too — so it never counts as working
 *  here, though it still claims its pane key in `seen`. */
export type FolderRunning = { sessions: number; runningBots: number; doneUnread: number }

type BotHomeGroup = {
  homeKey: string
  memberId: string
  /** Host of the bot's home, to find its home's status feed when another window owns it. */
  hostId: ExecutionHostId
}

/** The home a member bot runs in; paused bots never run and groups have no home of their own. */
function runningGroups(members: readonly Entry[]): BotHomeGroup[] {
  return members.flatMap((entry) =>
    entry.kind === 'bot' && !entry.bot.paused
      ? [
          {
            homeKey: folderWorkspaceKey(entry.home.id),
            memberId: entry.id,
            hostId: entry.bot.hostId
          }
        ]
      : []
  )
}

/** The rows of one home as this window can see them: its own agent-status projection while this
 *  window owns the home, else the host's live session feed (the same split `useBotHomeStatus`
 *  uses: another window's home keeps no rows in this store). */
type HomeSource =
  | { kind: 'local' }
  | { kind: 'feed'; feed: ReturnType<typeof getStructuredAgentSessionStatusFeed> }

type RunningGroup = BotHomeGroup & { source: HomeSource }

function withSources(
  groups: readonly BotHomeGroup[],
  ownership: ReturnType<typeof useWindowOwnershipSnapshot>
): RunningGroup[] {
  return groups.map((group) => ({
    ...group,
    source: isWorkspaceOwnedByThisWindow(group.homeKey, group.hostId, ownership)
      ? { kind: 'local' }
      : { kind: 'feed', feed: getStructuredAgentSessionStatusFeed(botHostTarget(group.hostId)) }
  }))
}

function homeEntries(
  group: RunningGroup,
  statuses: ReturnType<AppStateView['getState']>['agentStatusByPaneKey']
): readonly AgentStatusEntry[] {
  return group.source.kind === 'feed'
    ? botHomeFeedAgentStatusEntries(group.source.feed.getSnapshot(), group.homeKey)
    : statuses.projection.entries(group.homeKey, statuses)
}

/** Reads the three counts from one store snapshot. The returned reader keeps its last answer for
 *  as long as this `view` and these homes last, and hands back the same object when the counts
 *  have not changed: `useSyncExternalStore` compares snapshots with `Object.is`, so a fresh object
 *  on every call would re-render until React's loop guard trips ("The result of getSnapshot should
 *  be cached to avoid an infinite loop"). */
function folderRunningReader(view: AppStateView, groups: readonly RunningGroup[]) {
  let last: FolderRunning | null = null
  return (): FolderRunning => {
    const state = view.getState()
    const statuses = state.agentStatusByPaneKey
    const unreadDone = state.unreadAgentCompletionPanes
    let sessions = 0
    let runningBots = 0
    let doneUnread = 0
    const seen = new Set<string>()
    const workingBots = new Set<string>()
    for (const group of groups) {
      for (const entry of homeEntries(group, statuses)) {
        if (isConfirmedWorking(entry)) {
          workingBots.add(group.memberId)
        }
        if (seen.has(entry.paneKey)) {
          continue
        }
        seen.add(entry.paneKey)
        if (isConfirmedWorking(entry)) {
          sessions += 1
        } else if (entry.state === 'done' && unreadDone[entry.paneKey]) {
          doneUnread += 1
        }
      }
    }
    runningBots = workingBots.size
    if (
      last &&
      last.sessions === sessions &&
      last.runningBots === runningBots &&
      last.doneUnread === doneUnread
    ) {
      return last
    }
    last = { sessions, runningBots, doneUnread }
    return last
  }
}

/** Wakes `listener` when the host feed changes any session that belongs to `homeKey` now or did
 *  before: a session leaving the home is a change for it too. Activates the feed while subscribed. */
function subscribeHomeFeed(
  feed: ReturnType<typeof getStructuredAgentSessionStatusFeed>,
  homeKey: string,
  listener: () => void
): (() => void)[] {
  const tracked = new Set<string>()
  const refresh = (): void => {
    tracked.clear()
    for (const summary of feed.getSnapshot().values()) {
      if (summary.workspaceId === homeKey) {
        tracked.add(summary.sessionId)
      }
    }
  }
  refresh()
  const unsubscribe = feed.subscribe((change) => {
    const relevant =
      change === null ||
      Array.from(change).some(
        (sessionId) =>
          tracked.has(sessionId) || feed.getSnapshot().get(sessionId)?.workspaceId === homeKey
      )
    if (relevant) {
      refresh()
      listener()
    }
  })
  return [feed.activate(), unsubscribe]
}

export function useFolderRunning(members: readonly Entry[]): FolderRunning {
  const view = useAppStateView()
  const ownership = useWindowOwnershipSnapshot()
  const groups = useMemo(() => withSources(runningGroups(members), ownership), [members, ownership])

  const subscribe = useCallback(
    (listener: () => void) => {
      const statuses = view.getState().agentStatusByPaneKey
      const localHomes: string[] = []
      const stops: (() => void)[] = []
      for (const group of groups) {
        if (group.source.kind === 'local') {
          localHomes.push(group.homeKey)
          continue
        }
        stops.push(...subscribeHomeFeed(group.source.feed, group.homeKey, listener))
      }
      for (const homeKey of new Set(localHomes)) {
        stops.push(statuses.projection.subscribe(`keys\0${homeKey}`, listener))
      }
      stops.push(statuses.subscribeChanges(listener))
      // Acknowledging a finished session clears its marker without touching any status row, so the
      // bell count also listens to the markers themselves.
      stops.push(subscribeAppStoreKeys(['unreadAgentCompletionPanes'], listener))
      return () => stops.forEach((stop) => stop())
    },
    [view, groups]
  )
  const read = useMemo(() => folderRunningReader(view, groups), [view, groups])
  return useAppViewExternalStore(subscribe, read)
}
