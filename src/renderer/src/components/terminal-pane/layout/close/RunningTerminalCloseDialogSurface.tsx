import { useLayoutEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import CloseTerminalDialog from './CloseTerminalDialog'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { runSleepWorktree } from '@/components/sidebar/workspace-actions/sleep/sleep-worktree-flow'
import { revalidateTerminalCloseSleep } from '@/components/terminal/tab-lifecycle/terminal-close-sleep'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

export default function RunningTerminalCloseDialogSurface(): React.JSX.Element {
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
  const updateSettings = useAppStore((state) => state.updateSettings)
  // Process probes can overlap the synchronous pinned queue; wait instead of stacking modal focus traps.
  const pinnedRequest = useAppStore((state) => state.pinnedTabCloseConfirm)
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
            onSleepInstead: async () => {
              if (pendingSleep.current === request.requestId) {
                return
              }
              pendingSleep.current = request.requestId
              setPendingSleepRequest(request.requestId)
              const epoch = operationEpoch.current
              try {
                const eligible = await revalidateTerminalCloseSleep(
                  worktreeId,
                  request.terminalTabId
                ).catch(() => false)
                const store = useRunningTerminalCloseConfirmStore
                const current = store.getState().runningTerminalCloseConfirm
                if (operationEpoch.current !== epoch || current?.requestId !== request.requestId) {
                  return
                }
                if (!eligible) {
                  // Why: without a word, a Sleep button that vanishes after the click reads as a glitch.
                  toast.error(
                    translate(
                      'auto.components.sidebar.sleep.worktree.flow.8bc3fc0671',
                      'Failed to sleep workspace'
                    )
                  )
                  store.setState({
                    runningTerminalCloseConfirm: {
                      ...current,
                      canSleepInstead: false,
                      sleepOfferCheck: undefined
                    }
                  })
                  return
                }
                if (dismissClose()) {
                  await runSleepWorktree(worktreeId)
                }
              } finally {
                if (
                  operationEpoch.current === epoch &&
                  pendingSleep.current === request.requestId
                ) {
                  pendingSleep.current = null
                  setPendingSleepRequest((current) =>
                    current === request.requestId ? null : current
                  )
                }
              }
            }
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
