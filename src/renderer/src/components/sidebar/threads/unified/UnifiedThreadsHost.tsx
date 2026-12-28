import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { shallow, useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { SavedThread, SidebarThread } from '../thread-record'
import { useThreadsEngine } from '../use-threads-engine'
import { unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { canReopenThread, closeArchivedPane } from './close-archived-pane'
import { plainTerminalThreads } from './plain-terminal-threads'
import { shownThreadTitle } from './thread-list-title'
import { withWaitingWorkers, workerAttention } from './worker-attention'
import { isThreadRunning } from './thread-archive-rule'
import { useUnarchiveReopened } from './use-unarchive-reopened'
import {
  NO_UNIFIED_THREADS,
  useUnifiedThreads,
  type UnifiedThreadActions
} from './unified-threads-store'

const newest = (a: SidebarThread, b: SidebarThread) => b.latestTimestamp - a.latestTimestamp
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

/** Records threads and publishes them to the cards and the thread list. Draws nothing. */
export default function UnifiedThreadsHost({ onOpen }: { onOpen: () => void }): null {
  const t = useTranslate()
  const profile = useAppStoreKey('activeOrcaProfileId')
  const { allThreads, storeData, isBotWorkspace, history, open, deleteThread, cancelReopen } =
    useThreadsEngine({
      onOpen,
      keepOpenThreads: true
    })
  const projection = storeData.agentStatusByPaneKey.projection
  // Until then every open thread looks closed.
  const tabsRestored = useAppStoreKey('workspaceSessionReady')
  const { threads: openThreads, doneThreads, closed, ready } = history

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
  const readAttention = useCallback(
    () =>
      workerAttention(
        allThreads,
        [...openThreads, ...doneThreads],
        storeData.runtimeAgentOrchestrationByPaneKey
      ),
    [allThreads, openThreads, doneThreads, storeData.runtimeAgentOrchestrationByPaneKey]
  )
  // Cards only need worker attention when an archive command runs.
  const attention = useMemo(
    () => (threadListOnly ? readAttention() : null),
    [threadListOnly, readAttention]
  )
  const isRunning = useCallback(
    (paneKey: string) =>
      isThreadRunning(projection, paneKey) || (attention ?? readAttention()).waiting.has(paneKey),
    [projection, attention, readAttention]
  )
  const running: SidebarThread[] = []
  const archivedOpen: SidebarThread[] = []
  if (attention) {
    for (const thread of doneThreads) {
      const target = isRunning(thread.paneKey) ? running : archivedOpen
      target.push(thread)
    }
  }
  const threads = useShallow((rows: readonly SidebarThread[]) => rows)(
    attention
      ? [
          ...openThreads,
          ...running,
          ...attention.unowned.filter((thread) => !isBotWorkspace(thread.worktree))
        ].map((thread) => {
          const waitingWorkers = attention.waiting.get(thread.paneKey)
          return waitingWorkers ? withWaitingWorkers(thread, waitingWorkers) : thread
        })
      : NO_UNIFIED_THREADS.threads
  )
  const archivedClosed = useMemo(
    () =>
      tabsRestored && threadListOnly
        ? closed.doneThreads.filter(canReopen)
        : NO_UNIFIED_THREADS.archived,
    [closed.doneThreads, tabsRestored, threadListOnly]
  )
  const stableArchivedOpen = useShallow((rows: readonly SidebarThread[]) => rows)(archivedOpen)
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
      get: (key: string) => openRecords.get(key) ?? closedRecords.get(key)
    }),
    [openRecords, closedRecords]
  )
  const closedThreads = useMemo(
    () =>
      tabsRestored && (threadListOnly || listsEarlier)
        ? closed.threads.filter(canReopen).toSorted(newest)
        : NO_UNIFIED_THREADS.closed,
    [closed.threads, tabsRestored, threadListOnly, listsEarlier]
  )
  const earlier = useMemo(
    () =>
      listsEarlier
        ? Map.groupBy(closedThreads, (thread) => getWorktreeHostIdentity(thread.worktree))
        : NO_UNIFIED_THREADS.earlier,
    [closedThreads, listsEarlier]
  )

  // The rows keep their identity through agent updates, so an unchanged list is the same list.
  const terminals = useShallow((rows: readonly SidebarThread[]) => rows)(
    useMemo(
      () =>
        listsTerminals
          ? plainTerminalThreads(storeData, isBotWorkspace, t('threads.terminal', 'Terminal'))
          : NO_UNIFIED_THREADS.terminals,
      [listsTerminals, storeData, isBotWorkspace, t]
    )
  )

  const terminalsByWorkspace = useMemo(
    () =>
      threadListOnly
        ? NO_UNIFIED_THREADS.terminalsByWorkspace
        : Map.groupBy(terminals, (thread) => getWorktreeHostIdentity(thread.worktree)),
    [terminals, threadListOnly]
  )

  const latest = useRef({ profile, history, isRunning, open, deleteThread })
  useLayoutEffect(() => {
    latest.current = { profile, history, isRunning, open, deleteThread }
  }, [profile, history, isRunning, open, deleteThread])

  const actions = useMemo<UnifiedThreadActions>(() => {
    const failed = (): boolean => {
      toast.error(t('threads.doneError', 'Could not save the thread status.'))
      return false
    }
    const setArchived = async (paneKey: string, done: boolean): Promise<boolean> => {
      const { records, canEdit, setDone } = latest.current.history
      const record = records.get(paneKey)
      return latest.current.profile !== profile ||
        !record ||
        record.pendingClose ||
        !canEdit(record.key)
        ? failed()
        : setDone(paneKey, done).then(() => true, failed)
    }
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
          if (thread && canReopenThread(record)) {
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
                  if (closedMatch) {
                    openThread(closedMatch)
                    return
                  }
                  const openRecord = history.records.get(paneKey)
                  if (paneClosed || openRecord?.key !== record.key) {
                    const key = openRecord?.key === record.key ? paneKey : `history:${record.key}`
                    void setArchived(key, false)
                    if (thread) {
                      latest.current.open({
                        ...thread,
                        paneKey: `history:${record.key}`,
                        saved: record
                      })
                    }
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

  // Before the publish below, so a profile switch clears the old rows and then shows the new ones.
  useLayoutEffect(
    () => () => {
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
        actions,
        archivedPanes,
        threadPanes,
        records: listedRecords,
        earlier,
        threads,
        closed: closedThreads,
        terminals,
        terminalsByWorkspace,
        archived
      })
    }
  }, [
    profile,
    ready,
    actions,
    archivedPanes,
    threadPanes,
    listedRecords,
    earlier,
    threads,
    closedThreads,
    terminals,
    terminalsByWorkspace,
    archived
  ])
  return null
}
