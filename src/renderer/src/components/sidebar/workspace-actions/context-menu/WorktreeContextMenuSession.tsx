import React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import {
  useWorktreeContextMenuModel,
  type WorktreeContextMenuProps
} from './use-worktree-context-menu-model'
import type { WorktreeContextMenuTrigger } from './use-worktree-context-menu-trigger'
import type { WorktreeContextMenuPopup } from './WorktreeContextMenuPopup'

const LazyWorktreeContextMenuPopup = lazyWithRetry(
  () =>
    import('./WorktreeContextMenuPopup').then((module) => ({
      default: module.WorktreeContextMenuPopup
    })),
  { reloadKey: 'worktree-context-menu-popup' }
)

/** Everything an opened card menu reads and does. A card mounts it on first open and keeps it, for the exit animation and follow-up dialogs. */
export function WorktreeContextMenuSession({
  menu,
  trigger,
  ...popup
}: {
  menu: WorktreeContextMenuProps
  trigger: WorktreeContextMenuTrigger
} & Omit<React.ComponentProps<typeof WorktreeContextMenuPopup>, 'model'>): React.JSX.Element {
  const model = useWorktreeContextMenuModel(menu, trigger)
  return (
    <React.Suspense fallback={null}>
      <LazyWorktreeContextMenuPopup model={model} {...popup} />
    </React.Suspense>
  )
}
