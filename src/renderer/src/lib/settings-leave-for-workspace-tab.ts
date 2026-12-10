import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { useAppStore } from '@/store'
import { settingsWindowOpenCount } from '@/store/slices/ui/settings-window-auto-close'

/**
 * Floating Settings would cover the workspace tab it opened; the floating browser sits above it instead.
 * Captured before the open, so a Settings visit started meanwhile stays open.
 */
export function captureSettingsLeaveForWorkspaceTab(): () => void {
  const opensAtStart = settingsWindowOpenCount()
  const stillOpenFromStart = (): boolean =>
    useAppStore.getState().settingsWindowOpen && settingsWindowOpenCount() === opensAtStart
  return () => {
    if (stillOpenFromStart()) {
      void leaveSettingsThen(stillOpenFromStart, () => useAppStore.getState().closeSettingsPage())
    }
  }
}
