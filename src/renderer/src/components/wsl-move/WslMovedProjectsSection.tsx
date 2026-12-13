import React, { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'

const WslMovedProjectsSectionSurface = lazy(() => import('./WslMovedProjectsSectionSurface'))

/**
 * Projects a WSL host now owns, listed read-only with the chats that stay on this computer, if any.
 * An entry with no chats can be hidden once its host lists it (`canHideWslMovedEntry`).
 */
const WslMovedProjectsSection = React.memo(function WslMovedProjectsSection() {
  const hasMovedProjects = useAppStore((state) => state.wslMovedProjects.length > 0)
  if (!hasMovedProjects) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <WslMovedProjectsSectionSurface />
    </Suspense>
  )
})

export default WslMovedProjectsSection
