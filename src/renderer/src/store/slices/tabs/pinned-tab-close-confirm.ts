import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'

/** A pending request to confirm closing a pinned tab, or a browser tab holding unsent notes.
 *  `onConfirm` runs the original close once the user accepts; the label is shown in the dialog. */
export type PinnedTabCloseConfirmRequest = {
  tabLabel: string
  /** Set when the prompt warns about unsent browser notes instead of a pin. */
  unsentNotes?: true
  batch?: { id: string; worktreeId: string; count: number }
  onConfirm: () => void
  onCancel?: () => void
}

export type PinnedTabCloseConfirmSlice = {
  pinnedTabCloseConfirm: PinnedTabCloseConfirmRequest | null
  requestPinnedTabCloseConfirm: (request: PinnedTabCloseConfirmRequest) => void
  cancelPinnedTabCloseRequest: (request: PinnedTabCloseConfirmRequest) => void
  confirmPinnedTabClose: () => void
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
      const active = get().pinnedTabCloseConfirm
      if (active) {
        if (request.batch && request.unsentNotes) {
          const batch = request.batch
          const matches = (other: PinnedTabCloseConfirmRequest): boolean =>
            other.unsentNotes === true &&
            other.batch?.id === batch.id &&
            other.batch.worktreeId === batch.worktreeId &&
            other.batch.count < 200
          const merge = (previous: PinnedTabCloseConfirmRequest): PinnedTabCloseConfirmRequest => ({
            tabLabel: [previous.tabLabel, request.tabLabel].filter(Boolean).join(' · '),
            unsentNotes: true,
            batch: { ...batch, count: (previous.batch?.count ?? 1) + 1 },
            onConfirm: () => {
              previous.onConfirm()
              request.onConfirm()
            },
            onCancel: () => {
              previous.onCancel?.()
              request.onCancel?.()
            }
          })
          if (matches(active)) {
            set({ pinnedTabCloseConfirm: merge(active) })
            return
          }
          const index = queuedRequests.findIndex(matches)
          if (index !== -1) {
            queuedRequests[index] = merge(queuedRequests[index])
            return
          }
        }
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

    confirmPinnedTabClose: () => {
      if (Date.now() < nextRequestActionAllowedAt) {
        return
      }
      const request = get().pinnedTabCloseConfirm
      if (!request) {
        return
      }
      // Advance before onConfirm so reentrant closes queue behind next real request, not stale prompt.
      advanceAfterAction()
      request.onConfirm()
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
