import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { shownThreadTitle } from './unified/thread-list-title'
import { createThreadOwnerChangeCheck } from './start-thread'
import type { SavedThread, SidebarThread, useThreadHistory } from './thread-history'
import { canReopenThread } from './can-reopen-thread'
import { nextSnoozeRevision } from './snooze/snooze-history'
import { launchPaneKey } from './thread-record'

type History = ReturnType<typeof useThreadHistory>

export function useDeleteThread(history: History, cancelReopen: () => void) {
  const confirm = useConfirmationDialog()
  const t = useTranslate()
  const latest = useRef<History | null>(history)
  useLayoutEffect(() => {
    latest.current = history
    return () => {
      latest.current = null
    }
  }, [history])
  const [deleting, setDeleting] = useState<string | null>(null)
  const deleteThread = async (thread: SidebarThread) => {
    if (deleting) {
      return
    }
    const record = history.records.get(thread.paneKey)
    if (!record) {
      // A worker listed only because it needs an answer has no saved thread.
      if (thread.waitingWorkers) {
        setDeleting(thread.paneKey)
        await confirmAndCloseWorker(thread, confirm, t).finally(() => setDeleting(null))
      }
      return
    }
    setDeleting(record.key)
    await confirmAndDeleteThread(thread, record, history, latest, cancelReopen, confirm, t).finally(
      () => setDeleting(null)
    )
  }
  return { deleting, deleteThread }
}

function deleteDescription(historyOnly: boolean, t: ReturnType<typeof useTranslate>) {
  // Orca in a browser keeps its own history, which reaches no other device.
  if (isWebClientLocation()) {
    return historyOnly
      ? t('threads.deleteClosedHere', 'Removes it from the sidebar. Saved sessions and files stay.')
      : t(
          'threads.deleteOpenHere',
          'Closes the pane and stops any running agent. Saved sessions and files stay.'
        )
  }
  return historyOnly
    ? t(
        'threads.deleteClosed',
        'Removes it from the list on all your devices. Saved sessions and files stay.'
      )
    : t(
        'threads.deleteOpen',
        'Closes the pane, stops any running agent and removes the thread from all your devices. Saved sessions and files stay.'
      )
}

function confirmDelete(
  thread: SidebarThread,
  historyOnly: boolean,
  confirm: ReturnType<typeof useConfirmationDialog>,
  t: ReturnType<typeof useTranslate>
) {
  if (useAppStore.getState().settings?.skipDeleteThreadConfirm) {
    return Promise.resolve(true)
  }
  return confirm({
    title: t('threads.deleteTitle', 'Delete thread “{{title}}”?', {
      title: shownThreadTitle(thread, t)
    }),
    description: deleteDescription(historyOnly, t),
    confirmLabel: t('common.delete', 'Delete'),
    confirmVariant: 'destructive',
    dontAskAgain: {
      onConfirmed: () => persistConfirmationSkipPreference('skipDeleteThreadConfirm')
    }
  })
}

async function confirmAndCloseWorker(
  thread: SidebarThread,
  confirm: ReturnType<typeof useConfirmationDialog>,
  t: ReturnType<typeof useTranslate>
) {
  const failed = () => toast.error(t('threads.closeError', 'Could not close the thread.'))
  try {
    const { prepareUnsavedWorkerClose } = await import('./close-unsaved-worker')
    const worker = await prepareUnsavedWorkerClose(thread)
    if (!(await confirmDelete(thread, worker.rowOnly, confirm, t))) {
      return
    }
    const result = await worker.close()
    if (result === 'changed') {
      toast.error(t('threads.changed', 'The thread changed. Try again.'))
    } else if (result === 'failed') {
      failed()
    }
  } catch {
    failed()
  }
}

async function confirmAndDeleteThread(
  thread: SidebarThread,
  record: SavedThread,
  history: History,
  latest: RefObject<History | null>,
  cancelReopen: () => void,
  confirm: ReturnType<typeof useConfirmationDialog>,
  t: ReturnType<typeof useTranslate>
) {
  const stale = createThreadOwnerChangeCheck(record.host)
  let reservation: SavedThread['pendingClose']
  const current = () => {
    const records = latest.current?.records
    const row = records?.get(thread.paneKey) ?? (reservation && records?.pending(reservation))
    return !stale() &&
      row?.key === record.key &&
      row.turn === record.turn &&
      latest.current?.canEdit(row.key)
      ? row
      : null
  }
  const changed = () => toast.error(t('threads.changed', 'The thread changed. Try again.'))
  const failed = () => toast.error(t('threads.closeError', 'Could not close the thread.'))
  const historyOnly = thread.saved && !record.pendingClose
  try {
    const plan = historyOnly
      ? null
      : await import('./close-thread').then((module) => module.prepareThreadClose(thread, record))
    if (!current()) {
      changed()
      return
    }
    if (!(await confirmDelete(thread, !!historyOnly, confirm, t))) {
      return
    }
    const row = current()
    if (!row) {
      changed()
      return
    }
    cancelReopen()
    let previous = row
    if (plan) {
      const assertCurrent = () => {
        if (!current()) {
          throw new Error('Thread changed before close')
        }
        plan.check()
      }
      assertCurrent()
      // Persist before dispatch. A retry already owns an unresolved stop.
      const stop = row.pendingClose ?? plan.pending
      const reserved = stop && !row.pendingClose
      if (reserved) {
        reservation = stop
        previous = { ...row, pendingClose: stop }
        await history.replace(row, previous)
      }
      const resolveStop = () => {
        const records = latest.current?.records
        const migrated = stop && records?.pending(stop)
        if (migrated) {
          return migrated
        }
        const remaining = records?.get(thread.paneKey) ?? records?.get(`history:${row.key}`)
        if (
          remaining &&
          (remaining.key !== row.key ||
            remaining.turn !== row.turn ||
            (remaining.pendingClose && remaining.pendingClose !== stop))
        ) {
          return null
        }
        return previous
      }
      let dispatched = false
      let closed = false
      try {
        assertCurrent()
        closed = await plan.close(() => {
          assertCurrent()
          dispatched = true
        })
      } finally {
        if (reserved && !dispatched && !closed) {
          const currentRow = resolveStop()
          if (currentRow) {
            const transient =
              currentRow.tabOnly &&
              currentRow.pane === launchPaneKey(thread.tab.id) &&
              currentRow.completionAt === undefined
            await history.replace(
              currentRow,
              transient ? null : { ...currentRow, pendingClose: undefined }
            )
          }
        }
      }
      if (!closed || stale()) {
        failed()
        return
      }
      const resolved = resolveStop()
      if (!resolved) {
        changed()
        return
      }
      previous = resolved
    }
    const stop = previous.pendingClose
    const launch =
      stop?.kind === 'terminal' && previous.pane === `launch-${parsePaneKey(stop.pane)?.tabId}`
    // Other computers can still have it: they must learn that it was deleted, and when.
    const marker =
      launch ||
      previous.pane === `launch-${thread.tab.id}` ||
      (historyOnly && !canReopenThread(previous))
        ? null
        : {
            ...previous,
            pendingClose: undefined,
            deleted: true,
            title: '',
            completionAt: nextSnoozeRevision(previous)
          }
    await history.replace(previous, marker).catch(() => {
      toast.error(t('threads.deleteError', 'Could not delete the thread.'))
    })
  } catch {
    failed()
  }
}
