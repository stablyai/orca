import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '../../../store/index'
import { runtimeEnvironmentDisplayName } from '../../../../../shared/remote-runtime/host-catalog/orca-cloud-environment-name'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { structuredChatShownName } from '@/runtime/native-chat/naming/structured-chat-shown-name'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useBotsEnabled, useHostBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../../shared/bot-types'
import { workspaceMayHaveAgent } from '../../../../../shared/bots/workspace-agent-resolution'
import type { ResumeCandidate } from '../tree/native-chat-resume-on-restart-grouping'
import { NATIVE_CHAT_RESUME_SETTING_SECTION_ID } from '../../settings/chat/native-chat-resume-setting-target'
import {
  useNativeChatRestartOffer,
  useNativeChatRestartRun
} from '../offers/native-chat-resume-on-restart-store'
import type { NativeChatRestartStore } from '../offers/native-chat-restart-runtime-store'
import type { ResumeFailureAction } from '../failures/native-chat-resume-failure-guidance'
import { resumeRunFailures } from '../runs/native-chat-resume-run-view'
import {
  resumeRowBot,
  resumeToastShowsDetails,
  resumeToastView
} from './native-chat-resume-toast-view'
import { NativeChatResumeToast } from './NativeChatResumeToast'
import { useResumeToastAutoDismiss } from './use-resume-toast-auto-dismiss'
import { appStoreActions } from '@/store/actions'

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
  const { candidates, failed, listedAt } = useNativeChatRestartOffer(true, store)
  const run = useNativeChatRestartRun(store)
  const failureBySession = useMemo(() => resumeRunFailures(run, failed), [run, failed])
  const view = useMemo(
    () => resumeToastView(run, candidates, failureBySession),
    [run, candidates, failureBySession]
  )
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const remote = store.target.kind === 'environment'
  // Read here, so a server renamed while its report is open updates in place.
  const environmentId = store.target.kind === 'environment' ? store.target.environmentId : null
  const machineName = useAppStore((state) =>
    environmentId === null
      ? undefined
      : (() => {
          const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
          // An Orca Cloud sandbox reads as its workspace, not the sandbox's machine name.
          return environment ? runtimeEnvironmentDisplayName(environment) : undefined
        })()
  )
  const close = useCallback(() => snoozeResumeToast(store), [store])

  const finishedRun = view.phase === 'finished' ? run : null
  useEffect(() => {
    if (finishedRun) {
      store.markFinishedNativeChatRestartRunShown(finishedRun)
    }
  }, [finishedRun, store])

  // Details and row changes resize it; without a fresh measure it would grow off the screen.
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
  const { onDetailsOpened } = useResumeToastAutoDismiss(
    view.phase === 'finished' && view.counts.needsYou === 0,
    close,
    root,
    resumeToastShowsDetails(view)
  )

  const feed = getStructuredAgentSessionStatusFeed(store.target)
  const nameFor = (sessionId: string, fallback: string) =>
    structuredChatShownName(feed, sessionId)?.trim() || fallback
  // Read host bots only after Details opens and a chat row can belong to a bot.
  const [detailsOpened, setDetailsOpened] = useState(false)
  const botsEnabled = useBotsEnabled()
  const hostId = getRuntimeTargetHostId(store.target)
  const mayHaveBot =
    detailsOpened &&
    view.rows.some(
      (row) =>
        row.candidate.surface !== 'terminal' && workspaceMayHaveAgent(row.candidate.workspaceId)
    )
  const hostBots = useHostBots(hostId, botsEnabled && mayHaveBot)
  const botFor = (candidate: ResumeCandidate): Bot | null =>
    resumeRowBot(hostBots, candidate, hostId)

  const onRowAction = (action: ResumeFailureAction, sessionId: string): void => {
    if (action === 'dismiss') {
      void store.dismissNativeChatRestartOffer([sessionId])
      return
    }
    if (action === 'retry') {
      void store.continueNativeChatRestartOffer([sessionId])
      return
    }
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
          listedAt={listedAt}
          nameFor={nameFor}
          botFor={botFor}
          onResume={(ids) => void store.continueNativeChatRestartOffer(ids)}
          onRowAction={onRowAction}
          onDetailsOpened={() => {
            setDetailsOpened(true)
            onDetailsOpened()
          }}
          onDismissAll={
            remote
              ? undefined
              : () => {
                  close()
                  void store.dismissNativeChatRestartOffer()
                }
          }
          onOpenSettings={() => {
            close()
            openSettingsPage()
            openSettingsTarget({
              pane: 'chat',
              repoId: null,
              sectionId: NATIVE_CHAT_RESUME_SETTING_SECTION_ID
            })
          }}
          onClose={close}
        />
      )}
    </div>
  )
}
