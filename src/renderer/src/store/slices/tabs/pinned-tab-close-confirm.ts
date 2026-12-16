import { getWorktreeTerminalTabIds } from '@/components/terminal/tab-lifecycle/terminal-close-target'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'

/** A pending request to confirm closing a pinned tab, an unpinned tab when opted in, or a browser tab holding unsent notes.
 *  `onConfirm` runs the original close once the user accepts; the label is shown in the dialog. */
export type PinnedTabCloseConfirmRequest = {
  tabLabel: string
  /** Set when the prompt warns about unsent browser notes instead of a pin. */
  unsentNotes?: true
  /** Set when the opt-in unpinned-tab prompt asks, not a pin. */
  unpinned?: true
  onConfirm: () => void
  onCancel?: () => void
  /** The terminal tab this prompt closes; the prompt is withdrawn when that tab goes away. */
  terminalTab?: { worktreeId: string; tabId: string }
}

/** True when the request's terminal tab has left the store without the user's answer. */
export function isPinnedTabCloseRequestStale(
  state: Pick<AppState, 'tabsByWorktree' | 'unifiedTabsByWorktree'>,
  request: PinnedTabCloseConfirmRequest | null
): boolean {
  const target = request?.terminalTab
  if (!target) {
    return false
  }
  return !getWorktreeTerminalTabIds(state, target.worktreeId).includes(target.tabId)
}

export type PinnedTabCloseConfirmSlice = {
  pinnedTabCloseConfirm: PinnedTabCloseConfirmRequest | null
  requestPinnedTabCloseConfirm: (request: PinnedTabCloseConfirmRequest) => void
  cancelPinnedTabCloseRequest: (request: PinnedTabCloseConfirmRequest) => void
  /** Withdraws open and queued prompts whose terminal tab closed without user action. */
  withdrawStalePinnedTabCloseRequests: () => void
  /** False when no request is open or the inter-request guard drops the click. */
  confirmPinnedTabClose: () => boolean
  dismissPinnedTabClose: () => void
}

export const createPinnedTabCloseConfirmSlice: StateCreator<
  AppState,
  [],
  [],
  PinnedTabCloseConfirmSlice
> = (set, get) => {
  const queuedRequests: PinnedTabCloseConfirmRequest[] = []
  let nextRequestActionAllowedAt = 0
  const INTER_REQUEST_ACTION_GUARD_MS = 350

  const advanceRequest = (): boolean => {
    const next = queuedRequests.shift() ?? null
    set({ pinnedTabCloseConfirm: next })
    return next !== null
  }
  const advanceAfterAction = (): void => {
    if (advanceRequest()) {
      nextRequestActionAllowedAt = Date.now() + INTER_REQUEST_ACTION_GUARD_MS
    }
  }

  return {
    pinnedTabCloseConfirm: null,

    requestPinnedTabCloseConfirm: (request) => {
      if (get().pinnedTabCloseConfirm) {
        // Queue simultaneous autonomous exits or replaced prompts strand earlier close cleanup/buffered exit state.
        queuedRequests.push(request)
        return
      }
      set({ pinnedTabCloseConfirm: request })
    },

    cancelPinnedTabCloseRequest: (request) => {
      if (get().pinnedTabCloseConfirm === request) {
        advanceAfterAction()
        return
      }
      const index = queuedRequests.indexOf(request)
      if (index !== -1) {
        queuedRequests.splice(index, 1)
      }
    },

    withdrawStalePinnedTabCloseRequests: () => {
      const state = get()
      const withdrawn: PinnedTabCloseConfirmRequest[] = []
      for (let index = queuedRequests.length - 1; index >= 0; index--) {
        if (isPinnedTabCloseRequestStale(state, queuedRequests[index])) {
          withdrawn.unshift(...queuedRequests.splice(index, 1))
        }
      }
      const current = state.pinnedTabCloseConfirm
      if (current && isPinnedTabCloseRequestStale(state, current)) {
        withdrawn.unshift(current)
        advanceAfterAction()
      }
      // Why: CLI close requests wait for an answer, so a withdrawn prompt still reports a cancel.
      for (const request of withdrawn) {
        request.onCancel?.()
      }
    },

    confirmPinnedTabClose: () => {
      if (Date.now() < nextRequestActionAllowedAt) {
        return false
      }
      const request = get().pinnedTabCloseConfirm
      if (!request) {
        return false
      }
      // Advance before onConfirm so reentrant closes queue behind next real request, not stale prompt.
      advanceAfterAction()
      request.onConfirm()
      return true
    },

    dismissPinnedTabClose: () => {
      if (Date.now() < nextRequestActionAllowedAt) {
        return
      }
      const request = get().pinnedTabCloseConfirm
      if (!request) {
        return
      }
      // Why: CLI close requests wait for a response even when the user cancels.
      advanceAfterAction()
      request.onCancel?.()
    }
  }
}
