import React, { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import { isRepoHidden } from '#shared/project/catalog/hidden-projects'
import { useReposInSpace } from '@/lib/spaces/space-scope'

const HiddenProjectsSectionSurface = lazy(() => import('./HiddenProjectsSectionSurface'))

/** Collapsed list of hidden projects under the workspace list, each with a Show action. */
const HiddenProjectsSection = React.memo(function HiddenProjectsSection() {
  const hasHiddenRepos = useReposInSpace(useUserManagedRepos()).some(isRepoHidden)
  if (!hasHiddenRepos || !isMainWindow()) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <HiddenProjectsSectionSurface />
    </Suspense>
  )
})

export default HiddenProjectsSection
