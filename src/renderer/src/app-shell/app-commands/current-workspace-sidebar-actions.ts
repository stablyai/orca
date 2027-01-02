import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import { revealCurrentReasonText } from '@/components/sidebar/worktree-list/navigation/reveal-current-reason-text'
import {
  requestScrollToCurrentWorkspaceReveal,
  requestScrollToCurrentWorkspaceRevealAndRename
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { workspaceRenameUnsupportedReason } from '@/lib/app-commands/workspace-rename-target'

/** Opens the sidebar and commits it at once, so its reveal listeners (or the holders waiting for a
 *  lazy section) are mounted before the request is sent. */
function openSidebarNow(): void {
  if (!useAppStore.getState().sidebarOpen) {
    flushSync(() => appStoreActions.setSidebarOpen(true))
  }
}

/** The crosshair button from the keyboard; when it is off, a toast gives the reason its tooltip would. */
export function revealCurrentWorkspace(): void {
  const target = readSidebarRevealTarget()
  if (target.section === 'none') {
    const threadListOnly = showsThreadListOnly(useAppStore.getState().settings)
    toast.info(revealCurrentReasonText(target.reason, threadListOnly, translate))
    return
  }
  openSidebarNow()
  requestScrollToCurrentWorkspaceReveal()
}

export function renameCurrentWorkspace(): void {
  // A bot's or group's page is its home, not a worktree: say so rather than rename
  // something else or queue a Projects reveal that can never land.
  const unsupported = workspaceRenameUnsupportedReason(readSidebarRevealTarget())
  if (unsupported) {
    toast.info(unsupported)
    return
  }
  openSidebarNow()
  requestScrollToCurrentWorkspaceRevealAndRename()
}
