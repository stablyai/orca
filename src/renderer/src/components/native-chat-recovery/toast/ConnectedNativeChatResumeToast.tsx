import { useCallback, useEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredChatShownName } from '@/runtime/native-chat/naming/structured-chat-shown-name'
import {
  useNativeChatRestartOffer,
  useNativeChatRestartRun
} from '../offers/native-chat-resume-on-restart-store'
import type { NativeChatRestartStore } from '../offers/native-chat-restart-runtime-store'
import { resumeRunFailures } from '../runs/native-chat-resume-run-view'
import { resumeToastView } from './native-chat-resume-toast-view'
import { NativeChatResumeToast } from './NativeChatResumeToast'
import { useResumeToastAutoDismiss } from './use-resume-toast-auto-dismiss'

/** Closing is a snooze: the host keeps the offer and the status bar keeps the way back to it. */
function snoozeResumeToast(store: NativeChatRestartStore): void {
  store.consumeNativeChatResumeOnRestartDialogRequest()
  store.releaseFinishedNativeChatRestartRun()
}

/** The toaster measures a toast only when it is issued; re-issuing in place keeps its state. */
function reissueResumeToast(store: NativeChatRestartStore, toastId: string): void {
  // Issuing a closed id would bring it back; a report that already left stays gone.
  if (!toast.getToasts().some((entry) => entry.id === toastId)) {
    return
  }
  toast.custom(() => <ConnectedNativeChatResumeToast store={store} toastId={toastId} />, {
    id: toastId
  })
}

export function ConnectedNativeChatResumeToast({
  store,
  toastId
}: {
  store: NativeChatRestartStore
  toastId: string
}): React.JSX.Element {
  const { candidates, failed } = useNativeChatRestartOffer(true, store)
  const run = useNativeChatRestartRun(store)
  const failureBySession = useMemo(() => resumeRunFailures(run, failed), [run, failed])
  const remote = store.target.kind === 'environment'
  const view = useMemo(
    () => resumeToastView(run, candidates, failureBySession, remote),
    [run, candidates, failureBySession, remote]
  )
  // Read here, so a server renamed while its report is open updates in place.
  const environmentId = store.target.kind === 'environment' ? store.target.environmentId : null
  const machineName = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    environmentId === null
      ? undefined
      : runtimeEnvironments.find((environment) => environment.id === environmentId)?.name
  )
  const close = useCallback(() => snoozeResumeToast(store), [store])

  const finishedRun = view.phase === 'finished' ? run : null
  useEffect(() => {
    if (finishedRun) {
      store.markFinishedNativeChatRestartRunShown(finishedRun)
    }
  }, [finishedRun, store])

  // Opening the list and row changes resize it; without a fresh measure it would grow off the screen.
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = root.current
    if (!node) {
      return
    }
    let height = node.getBoundingClientRect().height
    const observer = new ResizeObserver(() => {
      const next = node.getBoundingClientRect().height
      if (Math.abs(next - height) > 0.5) {
        height = next
        reissueResumeToast(store, toastId)
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [store, toastId])
  useResumeToastAutoDismiss(view.phase === 'finished' && view.counts.needsYou === 0, close, root)

  const feed = getStructuredAgentSessionStatusFeed(store.target)
  const nameFor = (sessionId: string, fallback: string) =>
    structuredChatShownName(feed, sessionId)?.trim() || fallback
  const onOpen = (sessionId: string): void => {
    const row = view.rows.find((entry) => entry.candidate.sessionId === sessionId)
    if (!row) {
      return
    }
    // Opening is read-only; the person's own send settles the record.
    close()
    const session = {
      agent: row.candidate.agent,
      structuredSession: { workspaceId: row.candidate.workspaceId, sessionId }
    }
    void (remote
      ? activateAiVaultStructuredSession(session, undefined, store.target)
      : activateAiVaultStructuredSession(session))
  }

  // The store drops a dismissal that meets another, so Dismiss all waits for the rows' own.
  const rowDismissals = useRef<Promise<void>>(undefined)
  const dismissRow = (sessionId: string): void => {
    const dismissal = store.dismissNativeChatRestartOffer([sessionId])
    rowDismissals.current = Promise.allSettled([rowDismissals.current, dismissal]).then(
      () => undefined
    )
  }
  const dismissAll = async (): Promise<void> => {
    close()
    await rowDismissals.current
    await store.dismissNativeChatRestartOffer()
  }

  // The wrapper always renders, so its size is observed from the first paint.
  return (
    <div
      ref={root}
      // Unstyled toasts aren't given the toaster's width; fill it rather than shrink to the text.
      // At sonner's own max-width:600px breakpoint every toast row is sized to the window instead, so
      // fill that row to keep both edges in line with the standard toasts stacked beside it.
      className="w-[var(--width,100%)] max-w-full [@media(max-width:600px)]:w-full"
    >
      {view.rows.length > 0 && (
        <NativeChatResumeToast
          view={view}
          machineName={remote ? machineName : undefined}
          nameFor={nameFor}
          onResume={(ids) => void store.continueNativeChatRestartOffer(ids)}
          onOpen={onOpen}
          onDismiss={remote ? undefined : dismissRow}
          onDismissAll={remote ? undefined : () => void dismissAll()}
          onClose={close}
        />
      )}
    </div>
  )
}
