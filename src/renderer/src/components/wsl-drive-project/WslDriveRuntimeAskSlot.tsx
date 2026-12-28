import React, { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

const WslDriveRuntimeAsks = lazy(() => import('./WslDriveRuntimeAsks'))
const WslRuntimeRetiredNotices = lazy(() => import('./WslRuntimeRetiredNotices'))

/** The ask applies to this Windows desktop's own projects only: hidden on Mac, Linux and web clients. */
export function WslDriveRuntimeAskSlot(): React.JSX.Element | null {
  if (
    !isWindowsUserAgent() ||
    isWebClientLocation() ||
    typeof window === 'undefined' ||
    window.api?.wslDriveProject === undefined
  ) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <WslDriveRuntimeAsks />
      <WslRuntimeRetiredNotices />
    </Suspense>
  )
}
