import { create } from 'zustand'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'

/** What the confirmation says is still running. */
export type CloseTerminalDialogCopyKind = 'command' | 'agent' | 'chat-agent' | 'worker'

/** A pending confirmation for closing a terminal tab whose shell still has a
 *  running child process. `onConfirm` performs the original close. */
export type RunningTerminalCloseConfirmRequest = {
  terminalTabId: string
  copyKind: CloseTerminalDialogCopyKind
  /** The agent the title names; absent when unknown or several agents are busy. */
  agent?: AgentType
  worktreeId?: string
  /** A chat's display identity is distinct from its one-use consent token. */
  chat?: { tabId: string; label: string; owner: ExecutionHostId | null }
  onConfirm: () => void
  onCancel?: () => void
}

type PendingCloseRequest = RunningTerminalCloseConfirmRequest & {
  requestId: number
}

export type RunningTerminalCloseConfirmState = {
  runningTerminalCloseConfirm: PendingCloseRequest | null
  queuedRequests: readonly PendingCloseRequest[]
  requestRunningTerminalCloseConfirm: (request: RunningTerminalCloseConfirmRequest) => void
  confirmRunningTerminalClose: () => void
  /** Opting out accepts only ordinary process and chat requests. */
  confirmAllRunningTerminalCloses: () => void
  dismissRunningTerminalClose: () => boolean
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
  let nextRequestId = 0
  // Guard dialog replacement against held Enter/double-click closing an unseen second tab, like pin confirmation.
  const INTER_REQUEST_ACTION_GUARD_MS = 350
  let nextRequestActionAllowedAt = 0

  const advanceRequest = (): boolean => {
    const [next = null, ...queuedRequests] = get().queuedRequests
    set({ runningTerminalCloseConfirm: next, queuedRequests })
    return next !== null
  }

  const guardNextAction = (revealedNextRequest: boolean): void => {
    nextRequestActionAllowedAt = revealedNextRequest
      ? Date.now() + INTER_REQUEST_ACTION_GUARD_MS
      : 0
  }

  return {
    runningTerminalCloseConfirm: null,
    queuedRequests: [],

    requestRunningTerminalCloseConfirm: (request) => {
      const visible = get().runningTerminalCloseConfirm
      // Async process probes allow duplicate clicks before opening; share one prompt while resolving both closes.
      const matches = (entry: PendingCloseRequest) =>
        entry.terminalTabId === request.terminalTabId &&
        (entry.copyKind === 'worker') === (request.copyKind === 'worker')
      if (visible && matches(visible)) {
        set({ runningTerminalCloseConfirm: mergeRequests(visible, request) })
        return
      }
      const { queuedRequests } = get()
      const queuedIndex = queuedRequests.findIndex(matches)
      if (queuedIndex !== -1) {
        set({
          queuedRequests: queuedRequests.map((entry, index) =>
            index === queuedIndex ? mergeRequests(entry, request) : entry
          )
        })
        return
      }
      const pending = { ...request, requestId: ++nextRequestId }
      if (visible) {
        // Queue rapid busy-tab closes or replacing the request strands its callback.
        set({ queuedRequests: [...queuedRequests, pending] })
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
      const { runningTerminalCloseConfirm, queuedRequests: queue } = get()
      if (!runningTerminalCloseConfirm || runningTerminalCloseConfirm.copyKind === 'worker') {
        return
      }
      const pending = [runningTerminalCloseConfirm, ...queue]
      const [next = null, ...queuedRequests] = pending.filter(
        (request) => request.copyKind === 'worker'
      )
      set({ runningTerminalCloseConfirm: next, queuedRequests })
      guardNextAction(next !== null)
      for (const request of pending) {
        if (request.copyKind !== 'worker') {
          request.onConfirm()
        }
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
