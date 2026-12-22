import { useCallback, useEffect } from 'react'
import {
  useFactoryWorkerChatStore,
  useFactoryWorkerChatSubscription
} from '@/lib/factory-workers/factory-worker-chat-store'

type FactoryWorkerLeafArgs = {
  savedLayout: { ptyIdsByLeafId?: Record<string, string> } | undefined
  tabPtyId: string | null | undefined
  getLeafIds: () => string[]
}

/** Which terminal leaves show a factory worker, and the chat opens still waiting for a leaf. */
export function useFactoryWorkerLeaves({
  savedLayout,
  tabPtyId,
  getLeafIds
}: FactoryWorkerLeafArgs) {
  useFactoryWorkerChatSubscription()
  const panesByPtyId = useFactoryWorkerChatStore((state) => state.panesByPtyId)
  const pendingOpen = useFactoryWorkerChatStore((state) => state.pendingOpen)
  const ptyIdForLeaf = useCallback(
    (leafId: string): string | null => {
      const bound = savedLayout?.ptyIdsByLeafId?.[leafId]
      // The tab-level pty only identifies a leaf when the tab has a single one.
      return bound ?? (getLeafIds().length === 1 ? (tabPtyId ?? null) : null)
    },
    [savedLayout, tabPtyId, getLeafIds]
  )
  const isFactoryWorkerLeaf = useCallback(
    (leafId: string | null): boolean => {
      const ptyId = leafId ? ptyIdForLeaf(leafId) : null
      return Boolean(ptyId && panesByPtyId[ptyId])
    },
    [ptyIdForLeaf, panesByPtyId]
  )
  return { isFactoryWorkerLeaf, factoryOpens: { pendingOpen, ptyIdForLeaf, getLeafIds } }
}

/** Shows chat for a worker the factory asked to open. */
export function useFactoryWorkerChatOpen(
  {
    pendingOpen,
    ptyIdForLeaf,
    getLeafIds
  }: ReturnType<typeof useFactoryWorkerLeaves>['factoryOpens'],
  unifiedTabId: string | null | undefined,
  setChatLeafId: (leafId: string) => void,
  setTabViewMode: (unifiedTabId: string, mode: 'chat') => void
): void {
  // Consumed once, so a later switch to the raw terminal is not overridden.
  useEffect(() => {
    if (!unifiedTabId) {
      return
    }
    for (const leafId of getLeafIds()) {
      const ptyId = ptyIdForLeaf(leafId)
      if (ptyId && useFactoryWorkerChatStore.getState().consumeOpen(ptyId)) {
        setChatLeafId(leafId)
        setTabViewMode(unifiedTabId, 'chat')
      }
    }
  }, [pendingOpen, unifiedTabId, getLeafIds, ptyIdForLeaf, setChatLeafId, setTabViewMode])
}
