import React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { ProjectGroupForms } from '../../worktree-list/rows/ProjectGroupDialogs'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'

const LazyWorktreeParentPickerPopover = lazyWithRetry(
  () =>
    import('../parenting/WorktreeParentPickerPopover').then((module) => ({
      default: module.WorktreeParentPickerPopover
    })),
  { reloadKey: 'worktree-parent-picker-popover' }
)

export function WorktreeContextMenuOverlays({ model }: { model: WorktreeContextMenuModel }) {
  return (
    <>
      {model.groupDialog ? (
        <ProjectGroupForms dialog={model.groupDialog} setDialog={model.changeGroupDialog} />
      ) : null}
      {model.parentPicker ? (
        <React.Suspense fallback={null}>
          <LazyWorktreeParentPickerPopover
            open={model.parentPickerOpen}
            clickedChild={model.parentPicker.child}
            anchorElement={model.parentPicker.anchorElement}
            onOpenChange={model.handleParentPickerOpenChange}
          />
        </React.Suspense>
      ) : null}
    </>
  )
}
