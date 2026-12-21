import { toast } from 'sonner'
import { readSidebarRevealTarget } from '@/components/sidebar/sidebar-reveal-target-state'
import {
  requestScrollToCurrentWorkspaceReveal,
  requestScrollToCurrentWorkspaceRevealAndRename
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useAppStore } from '../../store/index'
import { workspaceRenameUnsupportedReason } from './workspace-rename-target'

export function createSidebarRevealCurrentHandler(
  claim: (run: () => void) => boolean
): () => boolean {
  return () => {
    if (readSidebarRevealTarget().section === 'none') {
      return false
    }
    return claim(() => {
      const store = useAppStore.getState()
      if (!store.sidebarOpen) {
        store.setSidebarOpen(true)
      }
      requestScrollToCurrentWorkspaceReveal()
    })
  }
}

export function createWorkspaceRenameHandler(
  enabled: boolean,
  claim: (run: () => void) => boolean
): () => boolean {
  return () => {
    if (!enabled) {
      return false
    }
    return claim(() => {
      // A bot's or group's page is its home, not a worktree: say so rather than rename
      // something else or queue a Projects reveal that can never land.
      const unsupported = workspaceRenameUnsupportedReason(readSidebarRevealTarget())
      if (unsupported) {
        toast.info(unsupported)
        return
      }
      useAppStore.getState().setSidebarOpen(true)
      requestScrollToCurrentWorkspaceRevealAndRename()
    })
  }
}
