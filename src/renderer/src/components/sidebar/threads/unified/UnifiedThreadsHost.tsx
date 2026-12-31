import { newestClosed } from '../snooze/closed-snoozes'
import { useSnoozedThreads } from '../snooze/use-snoozed-threads'
import { useHostThreadSync } from '../host-sync/use-host-thread-sync'
import { usePhoneSnoozes } from '../snooze/use-phone-snoozes'
import { shareSnoozes } from '../snooze/shared-snoozes'
import { useAcknowledgeWake } from '../snooze/use-acknowledge-wake'
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { directCopyIdentity } from '#shared/remote-runtime/relay/relayed-wsl-listed-copies'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { useRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { selectWorkspaceListShown } from '@/components/app-rail/app-rail-layout'
import { selectSidebarShowingAgents } from '@/lib/activity-center-enabled'
import { selectSidebarProjectsShown } from '../../worktree-list/navigation/sidebar-keyboard-cycle-state'
import { CLOSE_WORKSPACE_BOARD_EVENT } from '../../workspace-board/surface/useWorkspaceBoardPanel'
import { shallow, useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { SavedThread, SidebarThread } from '../thread-record'
import { useThreadsEngine } from '../use-threads-engine'
import { unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { canReopenThread } from './close-archived-pane'
import { useThreadCommands } from './use-thread-commands'
import { useActiveThreadDoneShortcut } from './use-thread-done-shortcut'
import { combineListedThreads, workerAttention } from './worker-attention'
import { createDonePartition } from './done-partition'
import { isThreadRunning } from './thread-archive-rule'
import { useUnarchiveReopened } from './use-unarchive-reopened'
import {
  earlierCardKey,
  NO_UNIFIED_THREADS,
  useUnifiedThreads,
  type ThreadPaneState
} from './unified-threads-store'

const sameRows = (rows: readonly SidebarThread[]) => rows
const sameMap = (rows: ReadonlyMap<string, SavedThread>) => rows
const samePanes = (panes: ReadonlyMap<string, ThreadPaneState>) => panes

function createArchiveIndex() {
  let previous = NO_UNIFIED_THREADS.archivedPanes
  return (rows: readonly SidebarThread[]) => {
    const next = new Map<string, ReadonlySet<string>>()
    for (const [id, group] of Map.groupBy(rows, (row) => row.worktree.id)) {
      const panes = new Set(group.map((thread) => thread.paneKey))
      const old = previous.get(id)
      next.set(id, old && shallow(old, panes) ? old : panes)
    }
    if (!shallow(previous, next)) {
      previous = next
    }
    return previous
  }
}

function canListClosed({ saved }: SidebarThread): boolean {
  return saved !== undefined && (!!saved.pendingClose || canReopenThread(saved))
}

/** Either route's card can be the one listed, so a relayed workspace's rows go to both. */
function groupByCard(
  threads: readonly SidebarThread[],
  copies: ReturnType<typeof useRelayedWslCopies>,
  cardKey: (identity: string, repoId: string) => string = (identity) => identity
): ReadonlyMap<string, readonly SidebarThread[]> {
  const rows = new Map<string, SidebarThread[]>()
  for (const thread of threads) {
    const identity = getWorktreeHostIdentity(thread.worktree)
    const direct = copies && directCopyIdentity(identity, copies)
    for (const copy of direct ? [identity, direct] : [identity]) {
      const card = cardKey(copy, thread.worktree.repoId)
      rows.set(card, [...(rows.get(card) ?? []), thread])
    }
  }
  return rows
}

function closeWorkspaceBoard() {
  window.dispatchEvent(new CustomEvent(CLOSE_WORKSPACE_BOARD_EVENT))
}

function useUnifiedThreadSources() {
  const visible = useAppStoreFields(
    [
      'activeView',
      'sidebarOpen',
      'sidebarBody',
      'settings',
      'appRailIntroStage',
      'orcaProfileAuthStatus',
      'collapsedGroups'
    ],
    (state) =>
      selectWorkspaceListShown(state) &&
      !selectSidebarShowingAgents(state) &&
      selectSidebarProjectsShown(state)
  )
  const { threadListOnly, listsTerminals, listsEarlier } = useAppStoreKey(
    'settings',
    useShallow((settings) => {
      const view = unifiedSidebarView(settings)
      return {
        threadListOnly: view?.workspaces === false,
        listsTerminals: view?.plainTerminals === true,
        listsEarlier: view?.workspaces === true && view.closedThreads
      }
    })
  )
  const relayedCopies = useRelayedWslCopies()
  const directHosts = relayedCopies?.directHostByRelayedHost
  const engine = useThreadsEngine({
    onOpen: closeWorkspaceBoard,
    visible,
    threadListOnly,
    listsTerminals,
    keepOpenThreads: true,
    directHosts
  })
  return { engine, relayedCopies, directHosts, threadListOnly, listsEarlier }
}

/** Records threads and publishes them to the cards and the thread list. Draws nothing. */
export default function UnifiedThreadsHost(): null {
  useActiveThreadDoneShortcut()
  const profile = useAppStoreKey('activeOrcaProfileId')
  const { engine, relayedCopies, directHosts, threadListOnly, listsEarlier } =
    useUnifiedThreadSources()
  const {
    handles,
    workerIndexes,
    attentionIndex,
    layout,
    present: presentActivity,
    storeData,
    isBotWorkspace,
    history,
    open,
    deleteThread,
    cancelReopen
  } = engine
  const projection = storeData.agentStatusByPaneKey.projection
  // Until then every open thread looks closed.
  const tabsRestored = useAppStoreKey('workspaceSessionReady')
  const { threads: openThreads, doneThreads, closed, ready, workers } = history
  const observeWorker = useCallback(
    (pane: string) => {
      const index = workerIndexes.get(pane)
      return {
        thread: index === undefined ? undefined : workers[index],
        context: attentionIndex.contexts.get(pane)
      }
    },
    [workerIndexes, workers, attentionIndex.contexts]
  )

  const present = threadListOnly ? presentActivity : NO_UNIFIED_THREADS.present
  const liveLayout = threadListOnly ? layout : NO_UNIFIED_THREADS.layout
  const attention = useMemo(
    () => workerAttention(handles, attentionIndex, history.listed),
    [handles, attentionIndex, history.listed]
  )
  const waiting = attention.waiting.size ? attention.waiting : undefined
  const isRunning = useCallback(
    (paneKey: string) => isThreadRunning(projection, paneKey) || !!waiting?.has(paneKey),
    [projection, waiting]
  )
  const partition = useMemo(() => createDonePartition(projection), [projection])
  const { running, archivedOpen } = useAppStoreKey('agentStatusByPaneKey', () =>
    partition(doneThreads, waiting)
  )
  const stableRunning = useShallow(sameRows)(running)
  const stableArchivedOpen = useShallow(sameRows)(archivedOpen)
  const rawThreads = useMemo(
    () =>
      combineListedThreads(
        threadListOnly ? attention : null,
        stableRunning,
        openThreads,
        isBotWorkspace
      ),
    [threadListOnly, attention, stableRunning, openThreads, isBotWorkspace]
  )
  const listedThreads = useShallow(sameRows)(rawThreads)
  const archivedClosed = useMemo(
    () =>
      tabsRestored && threadListOnly
        ? closed.doneThreads.filter(canListClosed)
        : NO_UNIFIED_THREADS.archived,
    [closed.doneThreads, tabsRestored, threadListOnly]
  )
  const archived = useMemo(
    () => [...stableArchivedOpen, ...archivedClosed],
    [stableArchivedOpen, archivedClosed]
  )
  const [indexArchived] = useState(createArchiveIndex)
  const archivedPanes = useMemo(
    () => indexArchived(stableArchivedOpen),
    [indexArchived, stableArchivedOpen]
  )
  const openRecords = useShallow(sameMap)(history.openRecords)
  const threadPanes = useShallow(samePanes)(
    useMemo(() => {
      const panes = new Map<string, ThreadPaneState>()
      for (const [key, record] of openRecords) {
        panes.set(key, record.pendingClose ? 'closing' : waiting?.has(key) ? 'waiting' : 'open')
      }
      return panes
    }, [openRecords, waiting])
  )
  const closedRecords = closed.records
  const listedRecords = useMemo(
    () => ({
      openRecords,
      closedRecords,
      hasWoke: history.hasWoke || closedRecords.hasWoke,
      get: (key: string) => openRecords.get(key) ?? closedRecords.get(key)
    }),
    [openRecords, closedRecords, history.hasWoke]
  )
  const closedThreads = useMemo(
    () =>
      tabsRestored && (threadListOnly || listsEarlier)
        ? closed.threads.filter(canListClosed).toSorted(newestClosed)
        : NO_UNIFIED_THREADS.closed,
    [closed.threads, tabsRestored, threadListOnly, listsEarlier]
  )
  const { threads, snoozed, closedSnoozes, snoozedPanes } = useSnoozedThreads({
    history,
    observeWorker,
    waiting,
    tabsRestored,
    threads: listedThreads,
    present
  })
  usePhoneSnoozes(profile, history, snoozed, directHosts)
  useHostThreadSync(profile, history, tabsRestored, directHosts)
  useEffect(() => {
    if (profile && ready && tabsRestored) {
      shareSnoozes(profile, snoozed, closedSnoozes)
    }
  }, [profile, ready, tabsRestored, snoozed, closedSnoozes])
  const earlier = useMemo(
    () =>
      listsEarlier
        ? groupByCard(closedThreads, relayedCopies, earlierCardKey)
        : NO_UNIFIED_THREADS.earlier,
    [closedThreads, listsEarlier, relayedCopies]
  )

  const terminals = useShallow(sameRows)(history.terminals)
  const terminalsByWorkspace = useMemo(
    () =>
      threadListOnly
        ? NO_UNIFIED_THREADS.terminalsByWorkspace
        : groupByCard(
            terminals.filter((thread) => !thread.tabPaneKey),
            relayedCopies
          ),
    [terminals, threadListOnly, relayedCopies]
  )

  const actions = useThreadCommands({
    profile,
    history,
    isRunning,
    present,
    waiting,
    open,
    deleteThread,
    workerParent(pane, dispatch, workspace) {
      const { thread, context } = observeWorker(pane)
      if (context?.dispatchId !== dispatch || (thread && thread.worktree.id !== workspace)) {
        return undefined
      }
      return attention.coordinator(pane)
    }
  })
  useUnarchiveReopened(history, ready && tabsRestored, actions.restore)
  useAcknowledgeWake(profile, threadListOnly, history)

  // Before the publish below, so a profile switch clears the old rows and then shows the new ones.
  useLayoutEffect(
    () => () => {
      cancelReopen()
      useUnifiedThreads.setState(NO_UNIFIED_THREADS, true)
    },
    [profile, ready, cancelReopen]
  )
  useLayoutEffect(() => {
    if (ready) {
      useUnifiedThreads.setState({
        projection,
        actions,
        present,
        layout: liveLayout,
        archivedPanes,
        threadPanes,
        records: listedRecords,
        earlier,
        threads,
        closed: closedThreads,
        terminals,
        terminalsByWorkspace,
        snoozed,
        closedSnoozes,
        snoozedPanes,
        archived
      })
    }
  }, [
    profile,
    ready,
    projection,
    actions,
    present,
    liveLayout,
    archivedPanes,
    threadPanes,
    listedRecords,
    earlier,
    threads,
    closedThreads,
    terminals,
    terminalsByWorkspace,
    snoozed,
    closedSnoozes,
    snoozedPanes,
    archived
  ])
  return null
}
