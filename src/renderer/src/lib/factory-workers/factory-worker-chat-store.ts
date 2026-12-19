import { useEffect } from 'react'
import { create } from 'zustand'
import type { FactoryWorkerPane } from '../../../../shared/factory-workers/factory-worker-chat'

type FactoryWorkerChatState = {
  panesByPtyId: Record<string, FactoryWorkerPane>
  pendingOpen: Record<string, true>
  seed: (panes: readonly FactoryWorkerPane[]) => void
  open: (pane: FactoryWorkerPane) => void
  consumeOpen: (ptyId: string) => boolean
}

// Not persisted: core's in-memory registry is the authority and dies with the app.
export const useFactoryWorkerChatStore = create<FactoryWorkerChatState>()((set, get) => ({
  panesByPtyId: {},
  pendingOpen: {},
  seed: (panes) =>
    set((state) => ({
      panesByPtyId: {
        ...state.panesByPtyId,
        ...Object.fromEntries(panes.map((pane) => [pane.ptyId, pane]))
      }
    })),
  open: (pane) =>
    set((state) => ({
      panesByPtyId: { ...state.panesByPtyId, [pane.ptyId]: pane },
      pendingOpen: { ...state.pendingOpen, [pane.ptyId]: true }
    })),
  consumeOpen: (ptyId) => {
    if (!get().pendingOpen[ptyId]) {
      return false
    }
    set((state) => {
      const { [ptyId]: _consumed, ...pendingOpen } = state.pendingOpen
      return { pendingOpen }
    })
    return true
  }
}))

let subscribed = false

export function useFactoryWorkerChatSubscription(): void {
  useEffect(() => {
    if (subscribed) {
      return
    }
    subscribed = true
    const api = window.api?.plugins
    api?.onFactoryWorkerChatOpened?.((pane) => useFactoryWorkerChatStore.getState().open(pane))
    void api
      ?.listFactoryWorkerChats?.()
      .then((panes) => useFactoryWorkerChatStore.getState().seed(panes))
  }, [])
}
