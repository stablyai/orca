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
import { unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { canReopenThread, closeArchivedPane } from './close-archived-pane'
import { plainTerminalThreads } from './plain-terminal-threads'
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

function canReopen({ saved }: SidebarThread): boolean {
  return saved !== undefined && canReopenThread(saved)
}

/** Records threads and publishes them to the cards and the thread list. Draws nothing. */
export default function UnifiedThreadsHost({ onOpen }: { onOpen: () => void }): null {
  const t = useTranslate()
  const profile = useAppStoreKey('activeOrcaProfileId')
  const { storeData, isBotWorkspace, history, open, deleteThread, cancelReopen } = useThreadsEngine(
    {
      onOpen,
      keepOpenThreads: true
    }
  )
  const projection = useAppStoreKey('agentStatusByPaneKey', (status) => status.projection)
  // Until then every open thread looks closed.
  const tabsRestored = useAppStoreKey('workspaceSessionReady')
  const { threads: openThreads, doneThreads, closed, records, ready } = history

  const isRunning = useCallback(
    (thread: SidebarThread) => isThreadRunning(projection, thread.paneKey),
    [projection]
  )
  const running = doneThreads.filter(isRunning)
  const threads = useShallow((rows: readonly SidebarThread[]) => rows)(
    running.length ? [...openThreads, ...running] : openThreads
  )
  const archivedOpen = doneThreads.filter((thread) => !running.includes(thread))
  const archived = useShallow((rows: readonly SidebarThread[]) => rows)([
    ...archivedOpen,
    ...(tabsRestored ? closed.doneThreads.filter(canReopen) : [])
  ])
  const archivedPanes = useShallow(sameSet)(new Set(archivedOpen.map((thread) => thread.paneKey)))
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
  const listedRecords = useShallow(sameMap)(
    new Map(
      [...openThreads, ...doneThreads, ...closed.threads, ...closed.doneThreads].flatMap(
        ({ paneKey }) => {
          const record = records.get(paneKey)
          return record ? [[paneKey, record] as const] : []
        }
      )
    )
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

  const latest = useRef({ profile, history, projection, open, deleteThread })
  useLayoutEffect(() => {
    latest.current = { profile, history, projection, open, deleteThread }
  }, [profile, history, projection, open, deleteThread])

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
        const { history, projection } = latest.current
        return isThreadRunning(projection, thread.paneKey)
          ? undefined
          : history.records.get(thread.paneKey)
      })
      if (!closed) {
        toast.error(t('threads.closeError', 'Could not close the thread.'))
      }
    }
    return {
      open: (thread) => {
        const record = latest.current.history.records.get(thread.paneKey)
        if (record?.done && !record.pendingClose) {
          void setArchived(thread.paneKey, false)
        }
        latest.current.open(thread)
      },
      remove: (thread) => void latest.current.deleteThread(thread),
      restore: (paneKey) => void setArchived(paneKey, false),
      archive: (paneKey) => {
        if (isThreadRunning(latest.current.projection, paneKey)) {
          toast.error(
            t('threads.archiveRunning', 'This thread is running. Stop it or answer it first.')
          )
          return
        }
        const { threads, doneThreads, records } = latest.current.history
        const thread = [...threads, ...doneThreads].find((row) => row.paneKey === paneKey)
        const record = records.get(paneKey)
        void setArchived(paneKey, true).then((saved) => {
          if (!saved || latest.current.profile !== profile) {
            return
          }
          appStoreActions.acknowledgeAgents([paneKey], undefined, 'explicit')
          // Closing a conversation that cannot be reopened would lose it.
          if (thread && record && canReopenThread(record)) {
            void closePane(thread, record)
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
