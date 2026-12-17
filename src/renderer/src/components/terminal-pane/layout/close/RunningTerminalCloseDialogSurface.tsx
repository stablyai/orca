import { useLayoutEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import CloseTerminalDialog from './CloseTerminalDialog'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { runSleepWorktree } from '@/components/sidebar/workspace-actions/sleep/sleep-worktree-flow'
import { revalidateTerminalCloseSleep } from '@/components/terminal/tab-lifecycle/terminal-close-sleep'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

// Why: module scope, since React Compiler cannot compile try/finally without catch in a component.
async function sleepInsteadOfClose(args: {
  worktreeId: string
  terminalTabId: string
  requestId: number
  pendingSleep: { current: number | null }
  operationEpoch: { current: number }
  setPendingSleepRequest: (update: (current: number | null) => number | null) => void
  dismissClose: () => boolean
  notifyFailed: () => void
}): Promise<void> {
  const { worktreeId, requestId, pendingSleep, operationEpoch } = args
  if (pendingSleep.current === requestId) {
    return
  }
  pendingSleep.current = requestId
  args.setPendingSleepRequest(() => requestId)
  const epoch = operationEpoch.current
  try {
    const eligible = await revalidateTerminalCloseSleep(worktreeId, args.terminalTabId).catch(
      () => false
    )
    const store = useRunningTerminalCloseConfirmStore
    const current = store.getState().runningTerminalCloseConfirm
    if (operationEpoch.current !== epoch || current?.requestId !== requestId) {
      return
    }
    if (!eligible) {
      args.notifyFailed()
      store.setState({
        runningTerminalCloseConfirm: {
          ...current,
          canSleepInstead: false,
          sleepOfferCheck: undefined
        }
      })
      return
    }
    if (args.dismissClose()) {
      await runSleepWorktree(worktreeId)
    }
  } finally {
    if (operationEpoch.current === epoch && pendingSleep.current === requestId) {
      pendingSleep.current = null
      args.setPendingSleepRequest((current) => (current === requestId ? null : current))
    }
  }
}

export default function RunningTerminalCloseDialogSurface(): React.JSX.Element {
  const t = useTranslate()
  const request = useRunningTerminalCloseConfirmStore((state) => state.runningTerminalCloseConfirm)
  const pendingSleep = useRef<number | null>(null)
  const operationEpoch = useRef(0)
  const [pendingSleepRequest, setPendingSleepRequest] = useState<number | null>(null)
  const confirmClose = useRunningTerminalCloseConfirmStore(
    (state) => state.confirmRunningTerminalClose
  )
  const confirmAllCloses = useRunningTerminalCloseConfirmStore(
    (state) => state.confirmAllRunningTerminalCloses
  )
  const dismissClose = useRunningTerminalCloseConfirmStore(
    (state) => state.dismissRunningTerminalClose
  )
  const updateSettings = appStoreActions.updateSettings
  // Process probes can overlap the synchronous pinned queue; wait instead of stacking modal focus traps.
  const pinnedRequest = useAppStoreKey('pinnedTabCloseConfirm')
  const blockedByPinned = pinnedRequest !== null
  const recheckOffer = useRunningTerminalCloseConfirmStore(
    (state) => state.recheckRunningTerminalCloseSleepOffer
  )
  useLayoutEffect(() => {
    operationEpoch.current += 1
    pendingSleep.current = null
    setPendingSleepRequest(null)
    if (!blockedByPinned) {
      recheckOffer()
    }
    return () => {
      operationEpoch.current += 1
      pendingSleep.current = null
    }
  }, [blockedByPinned, recheckOffer])
  const worktreeId = request?.worktreeId
  const workspaceName = useAppStore((state) => {
    const worktree = worktreeId ? findWorktreeById(state, worktreeId) : null
    return worktree ? resolveWorktreeDisplayName(worktree) : undefined
  })

  return (
    <CloseTerminalDialog
      open={request !== null && pinnedRequest === null}
      copyKind={request?.copyKind ?? 'command'}
      // Pass the queued subject so checkbox reset runs even while the dialog stays open.
      {...(request ? { subjectKey: request.terminalTabId } : {})}
      workspaceName={workspaceName}
      sleepPending={request !== null && pendingSleepRequest === request.requestId}
      reserveSleepSpace={Boolean(request?.sleepOfferCheck)}
      // Validate before canceling; the tab stays listed so sleep can capture its resume record.
      {...(request?.canSleepInstead && worktreeId
        ? {
            onSleepInstead: () =>
              sleepInsteadOfClose({
                worktreeId,
                terminalTabId: request.terminalTabId,
                requestId: request.requestId,
                pendingSleep,
                operationEpoch,
                setPendingSleepRequest,
                dismissClose,
                // Why: without a word, a Sleep button that vanishes after the click reads as a glitch.
                notifyFailed: () =>
                  toast.error(
                    t(
                      'auto.components.sidebar.sleep.worktree.flow.8bc3fc0671',
                      'Failed to sleep workspace'
                    )
                  )
              })
          }
        : {})}
      onCancel={dismissClose}
      onConfirm={(dontAskAgain) => {
        if (dontAskAgain) {
          void updateSettings({ skipCloseTerminalWithRunningProcessConfirm: true })
          // Why: the user just opted out of this prompt; a queued one must not still appear.
          confirmAllCloses()
          return
        }
        confirmClose()
      }}
    />
  )
}
