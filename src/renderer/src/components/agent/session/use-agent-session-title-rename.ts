import { useCallback } from 'react'
import { useAppStore } from '@/store/index'

/** Binds a row's rename to its tab's custom title. */
export function useAgentSessionTitleRename({ tabId }: { tabId: string }): {
  renameSession: (title: string | null) => void
} {
  const setTabCustomTitle = useAppStore((s) => s.setTabCustomTitle)
  const renameSession = useCallback(
    (title: string | null) => setTabCustomTitle(tabId, title),
    [setTabCustomTitle, tabId]
  )
  return { renameSession }
}
