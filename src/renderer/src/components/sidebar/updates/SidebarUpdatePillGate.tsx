import { useAppStoreFields } from '@/store/use-app-store-keys'
import React, { Suspense, useState } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { classifyAppKind } from './sidebar-update-pill-model'

const SidebarUpdatePill = lazy(() =>
  import('./SidebarUpdatePill').then((m) => ({ default: m.SidebarUpdatePill }))
)

export const SidebarUpdatePillGate = React.memo(function SidebarUpdatePillGate() {
  const show = useAppStoreFields(
    ['updateStatus', 'dismissedUpdateVersion', 'updateUserInitiatedCycle', 'updateSettingsRun'],
    ({
      updateStatus: status,
      dismissedUpdateVersion: dismissed,
      updateUserInitiatedCycle: initiated,
      updateSettingsRun: settingsRun
    }) =>
      !!classifyAppKind(
        status,
        dismissed,
        initiated,
        isPairedWebClientWindow(),
        settingsRun !== null
      )
  )
  // Once shown, the pill stays mounted so it can play its exit.
  const [mounted, setMounted] = useState(show)
  if (show && !mounted) {
    setMounted(true)
  }
  return mounted ? (
    <Suspense fallback={null}>
      <SidebarUpdatePill />
    </Suspense>
  ) : null
})
