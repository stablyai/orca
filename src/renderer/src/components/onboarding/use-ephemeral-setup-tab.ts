import { useEffect, useState } from 'react'
import type { brandEphemeralSetupTerminalWorktreeId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { appStoreActions } from '@/store/actions'

export type EphemeralSetupTab = { id: string; shellOverride: string | undefined }

/** Backs the inline terminal with a tab that lives as long as the caller. */
export function useEphemeralSetupTab({
  worktreeId,
  title,
  shellOverride,
  forceHostRuntime
}: {
  worktreeId: ReturnType<typeof brandEphemeralSetupTerminalWorktreeId>
  title: string
  shellOverride: string | undefined
  forceHostRuntime: boolean
}): EphemeralSetupTab | null {
  const createTab = appStoreActions.createTab
  const closeTab = appStoreActions.closeTab
  const setActiveTabForWorktree = appStoreActions.setActiveTabForWorktree
  const setTabCustomTitle = appStoreActions.setTabCustomTitle
  const [createdTab, setCreatedTab] = useState<EphemeralSetupTab | null>(null)

  useEffect(() => {
    const tab = createTab(worktreeId, undefined, shellOverride, {
      activate: false,
      recordInteraction: false,
      forceHostRuntime
    })
    setActiveTabForWorktree(worktreeId, tab.id)
    setTabCustomTitle(tab.id, title, { recordInteraction: false })
    setCreatedTab({ id: tab.id, shellOverride: tab.shellOverride })
    return () => {
      // Close the backing tab when setup disappears so installer shells cannot keep running invisibly.
      closeTab(tab.id, { recordInteraction: false, reason: 'cleanup' })
    }
  }, [
    closeTab,
    createTab,
    forceHostRuntime,
    setActiveTabForWorktree,
    setTabCustomTitle,
    shellOverride,
    title,
    worktreeId
  ])

  return createdTab
}
