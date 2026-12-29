import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ThreadChangeRefusal } from '../../../../src/shared/threads/thread-wire'
import type { TransientToastAction } from '../../components/feedback/toast-content'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { forgetReopenedThread, reopenThread } from './reopen-thread'
import type { ThreadAddress } from './row-thread'
import { closedThreadsRead } from './thread-operations'
import type { ThreadHandlers } from './thread-row-actions'
import type { ThreadSubject } from './thread-subject'
import type { ThreadChange, ThreadChangeOutcome } from './use-thread-writes'

/** Done, Wake and Delete for a thread, with Undo for the two that put it aside. */
export function useThreadActions(
  clients: readonly { hostId: string; client: RpcClient }[],
  changeThread: (thread: ThreadAddress, change: ThreadChange) => Promise<ThreadChangeOutcome>,
  showToast: (message: string, action?: TransientToastAction) => void
) {
  const t = useMobileTranslation()
  const clientsRef = useRef(clients)
  useEffect(() => {
    clientsRef.current = clients
  }, [clients])
  // What a sheet is about outlives its closing, so its words don't change on the way out.
  const [asked, setAsked] = useState<ThreadSubject | null>(null)
  const [deleting, setDeleting] = useState(false)
  const askDelete = useCallback((subject: ThreadSubject) => {
    setAsked(subject)
    setDeleting(true)
  }, [])

  const failed = useCallback(
    (outcome: Extract<ThreadChangeOutcome, { ok: false }>) => {
      const words: Record<ThreadChangeRefusal, () => string> = {
        thread_running: () =>
          t('agents.threads.stillRunning', 'It’s still running. Try again when it stops.'),
        thread_changed: () => t('agents.threads.changed', 'The thread changed. Try again.'),
        thread_missing: () => t('agents.threads.changed', 'The thread changed. Try again.'),
        thread_close_failed: () =>
          t('agents.threads.closeFailed', 'Couldn’t close the thread’s tab.')
      }
      showToast(
        outcome.refusal
          ? words[outcome.refusal]()
          : t('agents.threads.failed', 'Couldn’t update the thread.')
      )
    },
    [showToast, t]
  )

  /** Its tab closed when it was marked done, so taking that back opens it again, without going there. */
  const bringBack = useCallback(
    async (address: ThreadAddress) => {
      const { hostId, executionHost, id } = address
      const client = clientsRef.current.find((entry) => entry.hostId === hostId)?.client
      if (!client) {
        return
      }
      const target = executionHost ? scopeRpcClientToExecutionHost(client, executionHost) : client
      const closed = await closedThreadsRead
        .request(target, {})
        .then((reply) => {
          const list = closedThreadsRead.interpret(reply)
          return 'threads' in list ? list.threads.find((thread) => thread.id === id) : undefined
        })
        .catch(() => undefined)
      const reopened = closed
        ? await reopenThread(address, { client: target, thread: closed })
        : {
            kind: 'failed' as const,
            message: t('agents.threads.reopenFailed', 'Couldn’t reopen the thread.')
          }
      if (reopened.kind === 'failed') {
        showToast(reopened.message)
      }
    },
    [showToast, t]
  )

  const putAside = useCallback(
    async ({ address, thread }: ThreadSubject, change: ThreadChange, message: string) => {
      // Before it is sent: a reopen started once its tab has closed is to stand.
      const remember = change.action === 'done' ? forgetReopenedThread(address) : null
      const outcome = await changeThread(address, change)
      if (!outcome.ok || !outcome.result.closed) {
        remember?.()
      }
      if (!outcome.ok) {
        failed(outcome)
        return
      }
      const { change: expect, closed } = outcome.result
      const undo = async () => {
        const { state, until, doneAt } = thread
        const undone = await changeThread(address, {
          action: 'undo',
          expect,
          before: { state, until, doneAt }
        })
        if (!undone.ok) {
          failed(undone)
        } else if (closed) {
          await bringBack(address)
        }
      }
      showToast(message, {
        label: t('agents.threads.undo', 'Undo'),
        onPress: () => void undo()
      })
    },
    [bringBack, changeThread, failed, showToast, t]
  )

  const takeBack = useCallback(
    async ({ address }: ThreadSubject, action: 'reopen' | 'wake') => {
      const outcome = await changeThread(address, { action })
      if (outcome.ok) {
        showToast(t('agents.threads.back', 'Back in your list'))
      } else {
        failed(outcome)
      }
    },
    [changeThread, failed, showToast, t]
  )

  const handlers = useMemo<ThreadHandlers>(
    () => ({
      onDone: (subject) =>
        void putAside(
          subject,
          { action: 'done' },
          t('agents.threads.markedDone', 'Marked as done')
        ),
      onWake: (subject) => void takeBack(subject, 'wake'),
      onReopen: (subject) => void takeBack(subject, 'reopen'),
      onDelete: askDelete
    }),
    [askDelete, putAside, t, takeBack]
  )

  const remove = async ({ address }: ThreadSubject) => {
    const outcome = await changeThread(address, { action: 'delete' })
    if (!outcome.ok) {
      failed(outcome)
    }
  }

  const sheets = (
    <ConfirmModal
      visible={deleting}
      title={t('agents.threads.deleteTitle', 'Delete thread “{{title}}”?', {
        title: asked?.title ?? ''
      })}
      message={
        asked?.thread.closed
          ? t(
              'agents.threads.deleteClosed',
              'This removes the thread from your list. Saved sessions and workspace files are kept.'
            )
          : t(
              'agents.threads.deleteOpen',
              'This closes its tab, stops any running agent, and removes the thread from your list. Saved sessions and workspace files are kept.'
            )
      }
      confirmLabel={t('agents.threads.delete', 'Delete thread')}
      destructive
      onConfirm={() => {
        setDeleting(false)
        if (asked) {
          void remove(asked)
        }
      }}
      onCancel={() => setDeleting(false)}
    />
  )
  return { handlers, sheets }
}
