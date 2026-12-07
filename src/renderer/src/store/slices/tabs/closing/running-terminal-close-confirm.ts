import { create } from 'zustand'
import type { CloseTerminalDialogCopyKind } from '@/components/terminal-pane/layout/close/CloseTerminalDialog'

/** A pending confirmation for closing a terminal tab whose shell still has a
 *  running child process. `onConfirm` performs the original close. */
export type RunningTerminalCloseConfirmRequest = {
  terminalTabId: string
  copyKind: CloseTerminalDialogCopyKind
  /** The tab's workspace, named in the title. */
  worktreeId?: string
  /** Sleeping this workspace keeps the busy agents resumable, so it is offered instead. */
  canSleepInstead?: boolean
  /** Queued offers must be checked again when this request becomes visible. */
  checkSleepOffer?: () => Promise<boolean>
  onConfirm: () => void
  onCancel?: () => void
}

type PendingCloseRequest = RunningTerminalCloseConfirmRequest & {
  requestId: number
  sleepOfferCheck?: symbol
}

export type RunningTerminalCloseConfirmState = {
  runningTerminalCloseConfirm: PendingCloseRequest | null
  requestRunningTerminalCloseConfirm: (request: RunningTerminalCloseConfirmRequest) => void
  confirmRunningTerminalClose: () => void
  /** Opting out accepts visible and queued requests; no disabled confirmation may remain waiting. */
  confirmAllRunningTerminalCloses: () => void
  dismissRunningTerminalClose: () => boolean
  recheckRunningTerminalCloseSleepOffer: () => void
}

/** Merge duplicate tab requests so both initiating surfaces receive callbacks. */
function mergeRequests(
  pending: PendingCloseRequest,
  duplicate: RunningTerminalCloseConfirmRequest
): PendingCloseRequest {
  return {
    ...pending,
    onConfirm: () => {
      pending.onConfirm()
      duplicate.onConfirm()
    },
    onCancel: () => {
      pending.onCancel?.()
      duplicate.onCancel?.()
    }
  }
}

// Keep dialog-only state outside AppState: closeTerminalTab fixtures use partial stores and cannot safely dispatch through the app singleton.
export const useRunningTerminalCloseConfirmStore = create<RunningTerminalCloseConfirmState>()((
  set,
  get
) => {
  const queuedRequests: PendingCloseRequest[] = []
  let nextRequestId = 0
  // Guard dialog replacement against held Enter/double-click closing an unseen second tab, like pin confirmation.
  const INTER_REQUEST_ACTION_GUARD_MS = 350
  let nextRequestActionAllowedAt = 0

  const showRequest = (next: PendingCloseRequest | null): boolean => {
    const recheck = next?.checkSleepOffer && (next.canSleepInstead || next.sleepOfferCheck)
    const visible =
      recheck && next ? { ...next, canSleepInstead: false, sleepOfferCheck: Symbol() } : next
    set({ runningTerminalCloseConfirm: visible })
    if (visible?.sleepOfferCheck && visible.checkSleepOffer) {
      void Promise.resolve()
        .then(() => visible.checkSleepOffer!())
        .catch(() => false)
        .then((canSleepInstead) => {
          const current = get().runningTerminalCloseConfirm
          if (current && current.sleepOfferCheck === visible.sleepOfferCheck) {
            set({
              runningTerminalCloseConfirm: {
                ...current,
                canSleepInstead,
                sleepOfferCheck: undefined
              }
            })
          }
        })
    }
    return next !== null
  }

  const advanceRequest = (): boolean => showRequest(queuedRequests.shift() ?? null)

  const guardNextAction = (revealedNextRequest: boolean): void => {
    nextRequestActionAllowedAt = revealedNextRequest
      ? Date.now() + INTER_REQUEST_ACTION_GUARD_MS
      : 0
  }

  return {
    runningTerminalCloseConfirm: null,
    recheckRunningTerminalCloseSleepOffer: () => {
      showRequest(get().runningTerminalCloseConfirm)
    },

    requestRunningTerminalCloseConfirm: (request) => {
      const visible = get().runningTerminalCloseConfirm
      // Async process probes allow duplicate clicks before opening; share one prompt while resolving both closes.
      if (visible?.terminalTabId === request.terminalTabId) {
        set({ runningTerminalCloseConfirm: mergeRequests(visible, request) })
        return
      }
      const queuedIndex = queuedRequests.findIndex(
        (queued) => queued.terminalTabId === request.terminalTabId
      )
      if (queuedIndex !== -1) {
        queuedRequests[queuedIndex] = mergeRequests(queuedRequests[queuedIndex]!, request)
        return
      }
      const pending = { ...request, requestId: ++nextRequestId }
      if (visible) {
        // Queue rapid busy-tab closes or replacing the request strands its callback.
        queuedRequests.push(pending)
        return
      }
      set({ runningTerminalCloseConfirm: pending })
    },

    confirmRunningTerminalClose: () => {
      const request = get().runningTerminalCloseConfirm
      if (!request || Date.now() < nextRequestActionAllowedAt) {
        return
      }
      // Advance before onConfirm so reentrant closes cannot see the stale request.
      guardNextAction(advanceRequest())
      request.onConfirm()
    },

    confirmAllRunningTerminalCloses: () => {
      if (Date.now() < nextRequestActionAllowedAt) {
        return
      }
      const pending = [get().runningTerminalCloseConfirm, ...queuedRequests.splice(0)]
      set({ runningTerminalCloseConfirm: null })
      nextRequestActionAllowedAt = 0
      // No guard to arm: the queue is empty, so there is no next prompt to mis-click.
      for (const request of pending) {
        request?.onConfirm()
      }
    },

    dismissRunningTerminalClose: () => {
      const request = get().runningTerminalCloseConfirm
      if (!request || Date.now() < nextRequestActionAllowedAt) {
        return false
      }
      guardNextAction(advanceRequest())
      // Why: callers such as the tab-group model resume their own cleanup on cancel.
      request.onCancel?.()
      return true
    }
  }
})
