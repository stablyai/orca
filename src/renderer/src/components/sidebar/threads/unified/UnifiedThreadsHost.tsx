import { newestClosed } from '../snooze/closed-snoozes'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { directCopyIdentity } from '#shared/remote-runtime/relay/relayed-wsl-listed-copies'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { useRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { shallow, useShallow } from '@/store/shallow'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectWorkspaceListOpen } from '@/components/app-rail/app-rail-layout'
import { snoozeBaseline } from '../snooze/thread-snooze'
import { useSnoozedThreads } from '../snooze/use-snoozed-threads'
import { usePhoneSnoozes } from '../snooze/use-phone-snoozes'
import type { SavedThread, SidebarThread } from '../thread-record'
import { useAcknowledgeWake } from '../snooze/use-acknowledge-wake'
import { useThreadsEngine } from '../use-threads-engine'
import { unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { canReopenThread, closeArchivedPane, runsOtherWork } from './close-archived-pane'
import { createPlainTerminalSelector } from './plain-terminal-threads'
import { shownThreadTitle } from './thread-list-title'
import { combineListedThreads, workerAttention } from './worker-attention'
import { createDonePartition } from './done-partition'
import { isThreadRunning } from './thread-archive-rule'
import { useUnarchiveReopened } from './use-unarchive-reopened'
import {
  earlierCardKey,
  NO_UNIFIED_THREADS,
  useUnifiedThreads,
  type UnifiedThreadActions
} from './unified-threads-store'

const sameRows = (rows: readonly SidebarThread[]) => rows
const sameMap = (rows: ReadonlyMap<string, SavedThread>) => rows
const sameSet = (keys: Set<string>) => keys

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

function canReopen({ saved }: SidebarThread): boolean {
  return saved !== undefined && canReopenThread(saved)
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

/** Records threads and publishes them to the cards and the thread list. Draws nothing. */
// oxlint-disable-next-line max-lines-per-function -- one owner publishes every list together, and its close and undo steps share live refs.
export default function UnifiedThreadsHost({
  onOpen,
  visible
}: {
  onOpen: () => void
  visible: boolean
}): null {
  const t = useTranslate()
  const profile = useAppStoreKey('activeOrcaProfileId')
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
  const {
    hidden,
    handles,
    attentionIndex,
    workerIndexes,
    layout,
    present: presentActivity,
    storeData,
    isBotWorkspace,
    history,
    open,
    deleteThread,
    cancelReopen
  } = useThreadsEngine({
    onOpen,
    visible,
    threadListOnly,
    keepOpenThreads: true,
    directHosts
  })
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
  const readAttention = useCallback(
    () => workerAttention(handles, attentionIndex, history.listed),
    [handles, attentionIndex, history.listed]
  )
  // A waiting worker still wakes its parent while workspace cards are showing.
  const trackAttention = threadListOnly || history.snoozed.length > 0
  const attention = useMemo(
    () => (trackAttention ? readAttention() : null),
    [trackAttention, readAttention]
  )
  const isRunning = useCallback(
    (paneKey: string) =>
      isThreadRunning(projection, paneKey) || (attention ?? readAttention()).waiting.has(paneKey),
    [projection, attention, readAttention]
  )
  const waiting = attention?.waiting.size ? attention.waiting : undefined
  const listedDone = threadListOnly ? doneThreads : NO_UNIFIED_THREADS.threads
  const partition = useMemo(() => createDonePartition(projection), [projection])
  const { running, archivedOpen } = partition(listedDone, waiting)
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
        ? closed.doneThreads.filter(canReopen)
        : NO_UNIFIED_THREADS.archived,
    [closed.doneThreads, tabsRestored, threadListOnly]
  )
  const archived = useMemo(
    () => [...stableArchivedOpen, ...archivedClosed],
    [stableArchivedOpen, archivedClosed]
  )
  // Workspaces mode never hides still-open panes from cards or status rollups.
  const [indexArchived] = useState(createArchiveIndex)
  const archivedPanes = useMemo(
    () => (threadListOnly ? indexArchived(stableArchivedOpen) : NO_UNIFIED_THREADS.archivedPanes),
    [indexArchived, stableArchivedOpen, threadListOnly]
  )
  const openRecords = useShallow(sameMap)(history.openRecords)
  const threadPanes = useShallow(sameSet)(
    useMemo(() => {
      const panes = new Set<string>()
      for (const rows of [openThreads, doneThreads]) {
        for (const { paneKey, tab } of rows) {
          if (paneKey !== `launch-${tab.id}` && openRecords.has(paneKey)) {
            panes.add(paneKey)
          }
        }
      }
      return panes
    }, [openThreads, doneThreads, openRecords])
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
        ? closed.threads.filter(canReopen).sort(newestClosed)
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
  const earlier = useMemo(
    () =>
      listsEarlier
        ? groupByCard(closedThreads, relayedCopies, earlierCardKey)
        : NO_UNIFIED_THREADS.earlier,
    [closedThreads, listsEarlier, relayedCopies]
  )

  const listOpen = useAppStoreFieldsWhen(
    listsTerminals && threadListOnly,
    ['activeView', 'appRailIntroStage', 'settings', 'sidebarOpen'],
    selectWorkspaceListOpen,
    false
  )
  // A folded thread list keeps its number keys, so its terminals must stay counted.
  const showTerminals = listsTerminals && (!hidden || listOpen)
  const plainTerminalThreads = useMemo(
    () => (listsTerminals ? createPlainTerminalSelector({ cardsShown: !threadListOnly }) : null),
    [listsTerminals, threadListOnly]
  )
  const terminals = useShallow((rows: readonly SidebarThread[]) => rows)(
    useMemo(
      () =>
        showTerminals && plainTerminalThreads
          ? plainTerminalThreads(storeData, isBotWorkspace, t('threads.terminal', 'Terminal'))
          : NO_UNIFIED_THREADS.terminals,
      [showTerminals, storeData, isBotWorkspace, t, plainTerminalThreads]
    )
  )

  const terminalsByWorkspace = useMemo(
    () =>
      threadListOnly
        ? NO_UNIFIED_THREADS.terminalsByWorkspace
        : groupByCard(terminals, relayedCopies),
    [terminals, threadListOnly, relayedCopies]
  )

  const latest = useRef({ profile, history, isRunning, open, deleteThread })
  const pendingUndoKeys = useRef<Set<string>>(new Set())
  useLayoutEffect(() => {
    latest.current = { profile, history, isRunning, open, deleteThread }
  }, [profile, history, isRunning, open, deleteThread])

  const actions = useMemo<UnifiedThreadActions>(() => {
    const failed = (): boolean => {
      toast.error(t('threads.doneError', 'Could not save the thread status.'))
      return false
    }
    const save = async (
      paneKey: string,
      write: (history: typeof latest.current.history) => Promise<void>
    ): Promise<boolean> => {
      const { records, canEdit } = latest.current.history
      const record = records.get(paneKey)
      return latest.current.profile !== profile ||
        !record ||
        record.pendingClose ||
        !canEdit(record.key)
        ? failed()
        : write(latest.current.history).then(() => true, failed)
    }
    const setArchived = (paneKey: string, done: boolean): Promise<boolean> =>
      save(paneKey, ({ setDone }) => setDone(paneKey, done))
    const closePane = async (thread: SidebarThread, record: SavedThread): Promise<boolean> => {
      const closed = await closeArchivedPane(thread, record, () => {
        const { history, isRunning } = latest.current
        return isRunning(thread.paneKey) ? undefined : history.records.get(thread.paneKey)
      })
      if (!closed) {
        toast.error(t('threads.closeError', 'Could not close the thread.'))
      }
      return closed
    }
    const openThread = (thread: SidebarThread): void => {
      const record = latest.current.history.records.get(thread.paneKey)
      if (record?.done && !record.pendingClose) {
        void setArchived(thread.paneKey, false)
      }
      latest.current.open(thread)
    }
    return {
      open: openThread,
      remove: (thread) => void latest.current.deleteThread(thread),
      restore: (paneKey) => void setArchived(paneKey, false),
      snooze: (thread, until) => {
        const { paneKey } = thread
        return save(paneKey, ({ setSnooze }) =>
          setSnooze(paneKey, {
            snoozedUntil: until,
            // A question arriving while the time picker is open should still wake it.
            ...snoozeBaseline(thread)
          })
        )
      },
      wake: (paneKey) => void save(paneKey, ({ setSnooze }) => setSnooze(paneKey, {})),
      archive: (paneKey, options) => {
        if (latest.current.isRunning(paneKey)) {
          toast.error(
            t('threads.archiveRunning', 'This thread is running. Stop it or answer it first.')
          )
          return
        }
        const { threads, doneThreads, records } = latest.current.history
        const thread = [...threads, ...doneThreads].find((row) => row.paneKey === paneKey)
        const record = records.get(paneKey)
        if (record) {
          pendingUndoKeys.current.delete(record.key)
        }
        void setArchived(paneKey, true).then(async (saved) => {
          // A new turn can arrive while the archive write is in flight.
          const current = latest.current.history.records.get(paneKey)
          if (
            !saved ||
            latest.current.profile !== profile ||
            !record ||
            current?.key !== record.key ||
            current.turn !== record.turn ||
            current.at !== record.at ||
            latest.current.isRunning(paneKey)
          ) {
            return
          }
          appStoreActions.acknowledgeAgents([paneKey], undefined, 'explicit')
          // Closing a conversation that cannot be reopened would lose it.
          let paneClosed = false
          if (
            thread &&
            canReopenThread(record) &&
            (record.chat || !(await runsOtherWork(thread)))
          ) {
            paneClosed = await closePane(thread, record)
            if (!paneClosed || latest.current.profile !== profile) {
              return
            }
          }
          // Skip the toast if the thread was restored or prompted while close was in flight.
          const latestRecord =
            latest.current.history.records.get(paneKey) ??
            latest.current.history.records.get(`history:${record.key}`)
          if (options?.undoToast && latestRecord?.key === record.key && latestRecord.done) {
            toast(t('threads.markedDoneToast', 'Marked as done'), {
              description: thread ? shownThreadTitle(thread, t) : record.title.trim() || undefined,
              action: {
                label: t('common.undo', 'Undo'),
                onClick: () => {
                  if (latest.current.profile !== profile) {
                    return
                  }
                  const { history } = latest.current
                  const closedMatch = history.closed.doneThreads.find(
                    (candidate) => candidate.saved?.key === record.key
                  )
                  if (!thread) {
                    // It was closed already, so Undo must not open it.
                    if (closedMatch) {
                      void setArchived(paneKey, false)
                    }
                    return
                  }
                  if (closedMatch) {
                    openThread(closedMatch)
                    return
                  }
                  const openRecord = history.records.get(paneKey)
                  if (paneClosed || openRecord?.key !== record.key) {
                    const key = openRecord?.key === record.key ? paneKey : `history:${record.key}`
                    if (history.records.get(key)) {
                      void setArchived(key, false)
                    } else {
                      pendingUndoKeys.current.add(record.key)
                    }
                    latest.current.open({
                      ...thread,
                      paneKey: `history:${record.key}`,
                      saved: record
                    })
                    return
                  }
                  void setArchived(paneKey, false)
                }
              }
            })
          }
        })
      }
    }
  }, [t, profile])
  useUnarchiveReopened(history, ready && tabsRestored, actions.restore)
  useAcknowledgeWake(profile, threadListOnly, history)
  useEffect(() => {
    if (pendingUndoKeys.current.size === 0) {
      return
    }
    for (const key of pendingUndoKeys.current) {
      const historyKey = `history:${key}`
      const closedRecord = history.records.get(historyKey)
      if (closedRecord) {
        if (!history.canEdit(key)) {
          continue
        }
        pendingUndoKeys.current.delete(key)
        if (closedRecord.done && !closedRecord.pendingClose) {
          actions.restore(historyKey)
        }
        continue
      }
      const doneMatch = history.doneThreads.find(
        (candidate) => history.records.get(candidate.paneKey)?.key === key
      )
      if (doneMatch) {
        if (!history.canEdit(key)) {
          continue
        }
        pendingUndoKeys.current.delete(key)
        const doneRecord = history.records.get(doneMatch.paneKey)
        if (doneRecord?.done && !doneRecord.pendingClose) {
          actions.restore(doneMatch.paneKey)
        }
        continue
      }
      if (
        history.threads.some((candidate) => history.records.get(candidate.paneKey)?.key === key)
      ) {
        pendingUndoKeys.current.delete(key)
      }
    }
  }, [history, actions])

  // Before the publish below, so a profile switch clears the old rows and then shows the new ones.
  useLayoutEffect(
    () => () => {
      pendingUndoKeys.current.clear()
      cancelReopen()
      // Settings only takes the sidebar away; without the rows, cards would change height on return.
      if (useAppStore.getState().activeOrcaProfileId !== profile) {
        useUnifiedThreads.setState(NO_UNIFIED_THREADS)
      }
    },
    [profile, cancelReopen]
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
