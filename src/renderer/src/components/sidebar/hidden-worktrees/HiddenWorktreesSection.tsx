import React, { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { hasHiddenWorktrees } from './hidden-worktree-rows'

const HiddenWorktreesSectionSurface = lazy(() => import('./HiddenWorktreesSectionSurface'))

/** Collapsed list of workspaces hidden from the sidebar, each with a Show action. */
const HiddenWorktreesSection = React.memo(function HiddenWorktreesSection() {
  const hasHidden = useAppStoreKey('worktreesByRepo', (worktreesByRepo) =>
    hasHiddenWorktrees(getIndexedAllWorktrees(worktreesByRepo))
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
