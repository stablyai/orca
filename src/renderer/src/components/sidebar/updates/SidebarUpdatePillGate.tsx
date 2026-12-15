import React, { Suspense } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKeys3 } from '@/store/use-app-store-keys'
import { classifyAppKind } from './sidebar-update-pill-model'

const SidebarUpdatePill = lazy(() =>
  import('./SidebarUpdatePill').then((m) => ({ default: m.SidebarUpdatePill }))
)

export const SidebarUpdatePillGate = React.memo(function SidebarUpdatePillGate() {
  const show = useAppStoreKeys3(
    'updateStatus',
    'dismissedUpdateVersion',
    'updateUserInitiatedCycle',
    (status, dismissed, initiated) =>
      !!classifyAppKind(status, dismissed, initiated, isPairedWebClientWindow())
  )
  return show ? (
    <Suspense fallback={null}>
      <SidebarUpdatePill />
    </Suspense>
  ) : null
})
