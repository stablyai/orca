import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ThreadChangeRefusal } from '../../../../src/shared/threads/thread-wire'
import { formatPhoneSnoozeTime } from '../../bots/items/bot-item-snooze-time'
import type { TransientToastAction } from '../../components/feedback/toast-content'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import type { ThreadPutAsideNotice } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-thread-put-aside'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { forgetReopenedThread, reopenThread } from './reopen-thread'
import type { ThreadAddress } from './row-thread'
import { closedThreadsRead } from './thread-operations'
import type { ThreadHandlers } from './thread-row-actions'
import type { ThreadSubject } from './thread-subject'
import { ThreadSnoozeSheet } from './ThreadSnoozeSheet'
import type { ThreadChange, ThreadChangeOutcome } from './use-thread-writes'
import { failToast } from '../../components/feedback/fail-toast'

type PutAsideThread = Omit<ThreadPutAsideNotice, 'at'>

/** Done, Snooze, Wake and Delete for a thread, with Undo for the two that put it aside. */
export function useThreadActions(
  clients: readonly { hostId: string; client: RpcClient }[],
  changeThread: (thread: ThreadAddress, change: ThreadChange) => Promise<ThreadChangeOutcome>,
  showToast: (message: string, action?: TransientToastAction) => void,
  /** From the thread's own screen: goes back, where the message shows instead. False if it stays. */
  leave?: (thread: PutAsideThread) => boolean
) {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const clientsRef = useRef(clients)
  useEffect(() => {
    clientsRef.current = clients
  }, [clients])
  // What a sheet is about outlives its closing, so its words don't change on the way out.
  const [asked, setAsked] = useState<ThreadSubject | null>(null)
  const [sheet, setSheet] = useState<'snooze' | 'delete' | null>(null)
  const ask = useCallback((subject: ThreadSubject, next: 'snooze' | 'delete') => {
    setAsked(subject)
    setSheet(next)
  }, [])

  const failed = useCallback(
    (outcome: Extract<ThreadChangeOutcome, { ok: false }>, retry?: TransientToastAction) => {
      const words: Record<ThreadChangeRefusal, () => string> = {
        thread_running: () =>
          t('agents.threads.stillRunning', 'It’s still running. Try again when it stops.'),
        thread_changed: () => t('agents.threads.changed', 'The thread changed. Try again.'),
        thread_missing: () => t('agents.threads.changed', 'The thread changed. Try again.'),
        thread_close_failed: () =>
          t('agents.threads.closeFailed', 'Couldn’t close the thread’s tab.')
      }
      failToast(
        showToast,
        outcome.refusal
          ? words[outcome.refusal]()
          : t('agents.threads.failed', 'Couldn’t update the thread.'),
        outcome.refusal ? undefined : retry
      )
    },
    [showToast, t]
  )

  /** Its tab closed when it was marked done, so taking that back opens it again, without going there. */
  const bringBack = useCallback(
    async (address: ThreadAddress, client: RpcClient) => {
      const { executionHost, id } = address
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

  // Since the message with their Undo came up.
  const openedAgain = useRef(new Set<string>())
  /** As on desktop, opening a done thread takes it out of Done. A refusal isn't worth interrupting that. */
  const takeOutOfDone = useCallback(
    ({ address, thread }: ThreadSubject) => {
      if (thread.state === 'done') {
        openedAgain.current.add(address.id)
        void changeThread(address, { action: 'reopen' })
      }
    },
    [changeThread]
  )

  const undo = useCallback(
    async function undo(thread: PutAsideThread): Promise<void> {
      const { hostId, executionHost, id, expect, closed, before } = thread
      const address = { hostId, executionHost, id }
      // Found now: a toast for another computer may be up by the time this one answers.
      const client = clientsRef.current.find((entry) => entry.hostId === hostId)?.client
      const undone = await changeThread(address, { action: 'undo', expect, before })
      if (!undone.ok) {
        // Opened again since, so nothing is left to undo.
        if (undone.refusal !== 'thread_changed' || !openedAgain.current.has(id)) {
          failed(undone, {
            label: t('agents.threads.undo', 'Undo'),
            onPress: () => void undo(thread)
          })
        }
      } else if (closed && client) {
        await bringBack(address, client)
      }
    },
    [bringBack, changeThread, failed, t]
  )
  const showPutAside = useCallback(
    (thread: PutAsideThread) => {
      openedAgain.current.delete(thread.id)
      showToast(thread.message, {
        label: t('agents.threads.undo', 'Undo'),
        onPress: () => void undo(thread)
      })
    },
    [showToast, t, undo]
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
      const { change: expect, closed = false } = outcome.result
      const { state, until, doneAt } = thread
      const put = { ...address, message, expect, closed, before: { state, until, doneAt } }
      if (!leave?.(put)) {
        showPutAside(put)
      }
    },
    [changeThread, failed, leave, showPutAside]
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
      onSnooze: (subject) => ask(subject, 'snooze'),
      onWake: (subject) => void takeBack(subject, 'wake'),
      onReopen: (subject) => void takeBack(subject, 'reopen'),
      onDelete: (subject) => ask(subject, 'delete')
    }),
    [ask, putAside, t, takeBack]
  )

  const snooze = (subject: ThreadSubject, until: number) =>
    void putAside(
      subject,
      { action: 'snooze', until },
      t('agents.threads.snoozedUntil', 'Snoozed until {{when}}', {
        when: formatPhoneSnoozeTime(until, Date.now(), locale)
      })
    )

  const remove = async ({ address }: ThreadSubject) => {
    const outcome = await changeThread(address, { action: 'delete' })
    if (!outcome.ok) {
      failed(outcome)
    }
  }

  const sheets = (
    <>
      <ThreadSnoozeSheet
        visible={sheet === 'snooze'}
        subtitle={asked?.title ?? ''}
        onClose={() => setSheet(null)}
        onSnooze={(until) => asked && snooze(asked, until)}
      />
      <ConfirmModal
        visible={sheet === 'delete'}
        title={t('agents.threads.deleteTitle', 'Delete thread “{{title}}”?', {
          title: asked?.title ?? ''
        })}
        message={
          asked?.thread.closed
            ? t(
                'agents.threads.deleteClosed',
                'This removes the thread from your list on all your devices. Saved sessions and workspace files are kept.'
              )
            : t(
                'agents.threads.deleteOpen',
                'This closes its tab, stops any running agent, and removes the thread from your list on all your devices. Saved sessions and workspace files are kept.'
              )
        }
        confirmLabel={t('agents.threads.delete', 'Delete thread')}
        destructive
        onConfirm={() => {
          setSheet(null)
          if (asked) {
            void remove(asked)
          }
        }}
        onCancel={() => setSheet(null)}
      />
    </>
  )
  return { handlers, sheets, showPutAside, takeOutOfDone }
}
