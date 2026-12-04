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
    // A page rendered on a remote host has no id here; its workspace's browser holds it.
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
