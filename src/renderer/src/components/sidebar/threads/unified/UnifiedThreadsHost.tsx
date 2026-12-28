import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { SavedThread, SidebarThread } from '../thread-record'
import { useThreadsEngine } from '../use-threads-engine'
import { showsThreadListOnly, unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { canReopenThread, closeArchivedPane } from './close-archived-pane'
import { plainTerminalThreads } from './plain-terminal-threads'
import { shownThreadTitle } from './thread-list-title'
import { workerAttention } from './worker-attention'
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
const EMPTY_PANES = new Set<string>()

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
  const projection = useAppStoreKey('agentStatusByPaneKey', (status) => status.projection)
  // Until then every open thread looks closed.
  const tabsRestored = useAppStoreKey('workspaceSessionReady')
  const { threads: openThreads, doneThreads, closed, records, ready } = history

  const { waiting, unowned } = useMemo(
    () =>
      workerAttention(
        allThreads,
        [...openThreads, ...doneThreads],
        storeData.runtimeAgentOrchestrationByPaneKey
      ),
    [allThreads, openThreads, doneThreads, storeData.runtimeAgentOrchestrationByPaneKey]
  )
  const isRunning = useCallback(
    (paneKey: string) => waiting.has(paneKey) || isThreadRunning(projection, paneKey),
    [projection, waiting]
  )
  const running: SidebarThread[] = []
  const archivedOpen: SidebarThread[] = []
  for (const thread of doneThreads) {
    const target = isRunning(thread.paneKey) ? running : archivedOpen
    target.push(thread)
  }
  const threads = useShallow((rows: readonly SidebarThread[]) => rows)(
    [
      ...openThreads,
      ...running,
      ...unowned.filter((thread) => !isBotWorkspace(thread.worktree))
    ].map((thread) => {
      const waitingWorkers = waiting.get(thread.paneKey)
      return waitingWorkers ? { ...thread, waitingWorkers } : thread
    })
  )
  const archivedClosed = useMemo(
    () => (tabsRestored ? closed.doneThreads.filter(canReopen) : []),
    [closed.doneThreads, tabsRestored]
  )
  const stableArchivedOpen = useShallow((rows: readonly SidebarThread[]) => rows)(archivedOpen)
  const archived = useMemo(
    () => [...stableArchivedOpen, ...archivedClosed],
    [stableArchivedOpen, archivedClosed]
  )
  const threadListOnly = useAppStoreKey('settings', showsThreadListOnly)
  // Workspaces mode never hides still-open panes from cards or status rollups.
  const archivedPanes = useShallow(sameSet)(
    threadListOnly ? new Set(archivedOpen.map((thread) => thread.paneKey)) : EMPTY_PANES
  )
  const threadPanes = useShallow(sameSet)(
    new Set(
      [...openThreads, ...doneThreads]
        .filter(
          (thread) =>
            thread.paneKey !== `launch-${thread.tab.id}` &&
            records.get(thread.paneKey) !== undefined
        )
        .map((thread) => thread.paneKey)
    )
  )
  const openRecords = useShallow(sameMap)(history.openRecords)
  const closedRecords = closed.records
  const listedRecords = useMemo(
    () => ({
      get: (key: string) => openRecords.get(key) ?? closedRecords.get(key)
    }),
    [openRecords, closedRecords]
  )
  const closedThreads = useMemo(
    () => (tabsRestored ? closed.threads.filter(canReopen).toSorted(newest) : []),
    [closed.threads, tabsRestored]
  )
  const earlier = useMemo(
    () => Map.groupBy(closedThreads, (thread) => getWorktreeHostIdentity(thread.worktree)),
    [closedThreads]
  )

  const listsTerminals = useAppStoreKey(
    'settings',
    (settings) => unifiedSidebarView(settings)?.plainTerminals === true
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
    () => Map.groupBy(terminals, (thread) => getWorktreeHostIdentity(thread.worktree)),
    [terminals]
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
    const closePane = async (thread: SidebarThread, record: SavedThread): Promise<void> => {
      const closed = await closeArchivedPane(thread, record, () => {
        const { history, isRunning } = latest.current
        return isRunning(thread.paneKey) ? undefined : history.records.get(thread.paneKey)
      })
      if (!closed) {
        toast.error(t('threads.closeError', 'Could not close the thread.'))
      }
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
        void setArchived(paneKey, true).then((saved) => {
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
          if (thread && canReopenThread(record)) {
            void closePane(thread, record)
          }
          if (options?.undoToast) {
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
                  if (openRecord?.key !== record.key) {
                    void setArchived(`history:${record.key}`, false)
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
