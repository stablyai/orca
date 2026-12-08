import React, { Suspense, useCallback } from 'react'
import { Trash2 } from 'lucide-react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { useDeletedWorkspaces } from './use-deleted-workspaces'

const RecentlyDeletedWorkspacesDialog = lazy(() => import('./RecentlyDeletedWorkspacesDialog'))

export const RecentlyDeletedWorkspacesBar = React.memo(function RecentlyDeletedWorkspacesBar() {
  const t = useTranslate()
  const count = useDeletedWorkspaces().length
  const activeModal = useAppStore((s) => s.activeModal)
  const openModal = useAppStore((s) => s.openModal)

  const handleOpen = useCallback(() => {
    openModal('recently-deleted-workspaces')
  }, [openModal])

  const dialog =
    activeModal === 'recently-deleted-workspaces' ? (
      <Suspense fallback={null}>
        <RecentlyDeletedWorkspacesDialog />
      </Suspense>
    ) : null

  if (count === 0) {
    return dialog
  }

  return (
    <>
      <div className="border-t border-worktree-sidebar-border px-2 py-1">
        <button
          type="button"
          onClick={handleOpen}
          data-testid="sidebar-recently-deleted-trigger"
          className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Trash2 className="size-3.5 shrink-0" />
            <span className="truncate">
              {t('auto.components.sidebar.deletedWorkspaces.sidebarLabel', 'Recently Deleted')}
            </span>
          </span>
          <span className="shrink-0 font-mono text-2xs tabular-nums">{count}</span>
        </button>
      </div>
      {dialog}
    </>
  )
})
