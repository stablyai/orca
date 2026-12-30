import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import {
  currentWindowWorkspaceClaims,
  isBotWindow
} from '@/lib/workspace/ownership/window-ownership-client'

export const WorktreeListChunk = lazyWithPreload(() => import('./WorktreeList'), {
  reloadKey: 'sidebar-worktree-list'
})

export const WorktreeViewportChunk = lazyWithPreload(
  () =>
    import('../viewport/VirtualizedWorktreeViewport').then((module) => ({
      default: module.VirtualizedWorktreeViewport
    })),
  { reloadKey: 'worktree-viewport' }
)

/** Warms the list and its rows together once a project is known. */
export function preloadWorktreeList(): void {
  if (isBotWindow() && currentWindowWorkspaceClaims().length === 0) {
    return
  }
  WorktreeListChunk.preload()
  WorktreeViewportChunk.preload()
}
