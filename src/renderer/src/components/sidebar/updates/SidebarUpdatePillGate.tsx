import { useAppStoreFields } from '@/store/use-app-store-keys'
import React, { Suspense } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { isUpdateCardVisible } from '@/components/maintenance/update-card/update-card-visibility'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { classifyAppKind } from './sidebar-update-pill-model'

const SidebarUpdatePill = lazy(() =>
  import('./SidebarUpdatePill').then((m) => ({ default: m.SidebarUpdatePill }))
)

export const SidebarUpdatePillGate = React.memo(function SidebarUpdatePillGate() {
  const show = useAppStoreFields(
    [
      'updateStatus',
      'dismissedUpdateVersion',
      'updateUserInitiatedCycle',
      'updateSettingsRun',
      'updateCardCollapsed'
    ],
    ({
      updateStatus: status,
      dismissedUpdateVersion: dismissed,
      updateUserInitiatedCycle: initiated,
      updateSettingsRun: settingsRun,
      updateCardCollapsed: collapsed
    }) =>
      !!classifyAppKind(
        status,
        dismissed,
        initiated,
        isPairedWebClientWindow(),
        settingsRun !== null
      ) &&
      // Only the main window mounts the update card.
      !(
        isMainWindow() &&
        isUpdateCardVisible({
          status,
          dismissedVersion: dismissed,
          cachedVersion: 'version' in status ? (status.version ?? null) : null,
          updateUserInitiatedCycle: initiated,
          collapsed
        })
      )
  )
  return show ? (
    <Suspense fallback={null}>
      <SidebarUpdatePill />
    </Suspense>
  ) : null
})
