import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import { revealCurrentReasonText } from '@/components/sidebar/worktree-list/navigation/reveal-current-reason-text'
import {
  requestScrollToCurrentWorkspaceReveal,
  requestScrollToCurrentWorkspaceRevealAndRename
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useAppStore } from '../../store/index'
import { workspaceRenameUnsupportedReason } from './workspace-rename-target'

/** The crosshair button from the keyboard; when it is off, a toast gives the reason its tooltip would. */
export function revealCurrentWorkspace(): void {
  const target = readSidebarRevealTarget()
  if (target.section === 'none') {
    toast.info(revealCurrentReasonText(target.reason, translate))
    return
  }
  useAppStore.getState().setSidebarOpen(true)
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
  useAppStore.getState().setSidebarOpen(true)
  requestScrollToCurrentWorkspaceRevealAndRename()
}
