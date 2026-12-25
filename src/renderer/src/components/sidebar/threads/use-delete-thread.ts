import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { removeClosedStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-remove-closed'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { createThreadOwnerChangeCheck } from './start-thread'
import type { SavedThread, SidebarThread, useThreadHistory } from './thread-history'

type History = ReturnType<typeof useThreadHistory>

export function useDeleteThread(history: History, reopen: RefObject<AbortController | null>) {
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
    const record = history.records.get(thread.paneKey)
    if (!record || deleting) {
      return
    }
    setDeleting(record.key)
    await confirmAndDeleteThread(thread, record, history, latest, reopen, confirm, t).finally(() =>
      setDeleting(null)
    )
  }
  return { deleting, deleteThread }
}

async function confirmAndDeleteThread(
  thread: SidebarThread,
  record: SavedThread,
  history: History,
  latest: RefObject<History | null>,
  reopen: RefObject<AbortController | null>,
  confirm: ReturnType<typeof useConfirmationDialog>,
  t: ReturnType<typeof useTranslate>
) {
  const stale = createThreadOwnerChangeCheck(record.host)
  const current = () => {
    const row = latest.current?.records.get(thread.paneKey)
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
    const confirmed = await confirm({
      title: t('threads.deleteTitle', 'Delete thread “{{title}}”?', { title: thread.paneTitle }),
      description: historyOnly
        ? t(
            'threads.deleteClosed',
            'This removes the thread from the sidebar. Saved sessions and workspace files are kept.'
          )
        : t(
            'threads.deleteOpen',
            'This closes the pane, stops any running agent, and removes the thread from the sidebar. Saved sessions and workspace files are kept.'
          ),
      confirmLabel: t('threads.delete', 'Delete thread'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    const row = current()
    if (!row) {
      changed()
      return
    }
    reopen.current?.abort()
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
            const transient = currentRow.pane === `launch-${thread.tab.id}`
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
    const marker =
      historyOnly || launch || previous.pane === `launch-${thread.tab.id}`
        ? null
        : { ...previous, pendingClose: undefined, deleted: true, title: '' }
    await history.replace(previous, marker).then(
      () => {
        if (record.chat) {
          // Best effort: an older host has no closed list to take it off.
          void removeClosedStructuredAgentSession(record.host, record.chat).catch(() => {})
        }
      },
      () => {
        toast.error(t('threads.deleteError', 'Could not delete the thread.'))
      }
    )
  } catch {
    failed()
  }
}
