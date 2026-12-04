import { toast } from 'sonner'
import { browserPageActivationFailureMessage } from '@/components/tab-bar/create-entry/open-tab-selection-routing'
import { activateBrowserPagePaletteResult } from '@/lib/browser/palette/browser-page-palette-activation'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store/index'
import { findPage } from '@/store/slices/browser/pages/browser-page-records'
import type { BackgroundLinkOpenTarget } from './background-link-open-toast'

/** Brings a background-opened page forward as a foreground open would: its workspace, then its tab. */
export function revealBackgroundLinkPage({ worktreeId, pageId }: BackgroundLinkOpenTarget): void {
  const page = pageId ? findPage(useAppStore.getState().browserPagesByWorkspace, pageId) : null
  if (!page) {
    // Remote link opens report their page once the host materializes it; one that reported none
    // (or has since closed) can only be found in its workspace.
    activateAndRevealWorkspace(worktreeId)
    return
  }
  const activation = activateBrowserPagePaletteResult({
    pageId: page.id,
    workspaceId: page.workspaceId,
    worktreeId: page.worktreeId
  })
  // A blocked activation already told the user why.
  if (activation.status === 'failed') {
    toast.error(browserPageActivationFailureMessage(activation.reason))
  }
}
