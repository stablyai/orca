import {
  createWorktreeContextMenuDeleteIntent,
  deferWorktreeContextMenuDeleteIntent
} from '../../../sidebar/workspace-actions/context-menu/worktree-context-menu-delete-intent'
import type { ResourceManagerWorktreeTarget } from './resource-manager-worktree-target'

/** Pins the clicked instance, so a workspace that takes over its path before the funnel runs is refused. */
export function deleteResourceManagerWorktree(target: ResourceManagerWorktreeTarget): void {
  deferWorktreeContextMenuDeleteIntent(
    createWorktreeContextMenuDeleteIntent({
      worktree: target,
      batchDeleteWorktrees: [],
      isMultiContext: false
    })
  )
}
