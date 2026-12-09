import React, { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { hasHiddenWorktrees } from './hidden-worktree-rows'

const HiddenWorktreesSectionSurface = lazy(() => import('./HiddenWorktreesSectionSurface'))

/** Collapsed list of workspaces hidden from the sidebar, each with a Show action. */
const HiddenWorktreesSection = React.memo(function HiddenWorktreesSection() {
  const hasHidden = useAppStore((state) =>
    hasHiddenWorktrees(getIndexedAllWorktrees(selectWorktreesByRepo(state)))
  )
  if (!hasHidden) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <HiddenWorktreesSectionSurface />
    </Suspense>
  )
})

export default HiddenWorktreesSection
