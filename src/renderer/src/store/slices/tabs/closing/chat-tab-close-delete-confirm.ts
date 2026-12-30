import { create } from 'zustand'

export type ChatTabCloseDeleteConfirmRequest = {
  tabId: string
  tabLabel: string
  onCloseOnly: () => void
  onCloseAndDelete: () => void
  onCancel?: () => void
}

type PendingChatTabCloseDeleteRequest = ChatTabCloseDeleteConfirmRequest & {
  requestId: number
}

export type ChatTabCloseDeleteConfirmState = {
  chatTabCloseDeleteConfirm: PendingChatTabCloseDeleteRequest | null
  queuedRequests: readonly PendingChatTabCloseDeleteRequest[]
  requestChatTabCloseDeleteConfirm: (request: ChatTabCloseDeleteConfirmRequest) => void
  confirmCloseOnly: () => void
  confirmCloseAndDelete: () => void
  dismissChatTabCloseDelete: () => void
}

export const useChatTabCloseDeleteConfirmStore = create<ChatTabCloseDeleteConfirmState>()((
  set,
  get
) => {
  let nextRequestId = 0
  const INTER_REQUEST_ACTION_GUARD_MS = 350
  let nextRequestActionAllowedAt = 0

  const advanceRequest = (): boolean => {
    const [next = null, ...queuedRequests] = get().queuedRequests
    set({ chatTabCloseDeleteConfirm: next, queuedRequests })
    return next !== null
  }

  const guardNextAction = (revealedNextRequest: boolean): void => {
    nextRequestActionAllowedAt = revealedNextRequest
      ? Date.now() + INTER_REQUEST_ACTION_GUARD_MS
      : 0
  }

  return {
    chatTabCloseDeleteConfirm: null,
    queuedRequests: [],

    requestChatTabCloseDeleteConfirm: (request) => {
      const visible = get().chatTabCloseDeleteConfirm
      if (visible?.tabId === request.tabId) {
        return
      }
      const { queuedRequests } = get()
      if (queuedRequests.some((entry) => entry.tabId === request.tabId)) {
        return
      }
      const pending = { ...request, requestId: ++nextRequestId }
      if (visible) {
        set({ queuedRequests: [...queuedRequests, pending] })
        return
      }
      set({ chatTabCloseDeleteConfirm: pending })
    },

    confirmCloseOnly: () => {
      const request = get().chatTabCloseDeleteConfirm
      if (!request || Date.now() < nextRequestActionAllowedAt) {
        return
      }
      guardNextAction(advanceRequest())
      request.onCloseOnly()
    },

    confirmCloseAndDelete: () => {
      const request = get().chatTabCloseDeleteConfirm
      if (!request || Date.now() < nextRequestActionAllowedAt) {
        return
      }
      guardNextAction(advanceRequest())
      request.onCloseAndDelete()
    },

    dismissChatTabCloseDelete: () => {
      const request = get().chatTabCloseDeleteConfirm
      if (!request || Date.now() < nextRequestActionAllowedAt) {
        return
      }
      guardNextAction(advanceRequest())
      request.onCancel?.()
    }
  }
})
