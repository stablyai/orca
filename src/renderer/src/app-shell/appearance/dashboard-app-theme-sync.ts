import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { DashboardAppTheme } from '../../../../shared/plugins/appearance/dashboard-app-theme'
import type { PluginThemeRegistration } from '../../../../shared/plugins/artifacts/plugin-theme-artifact'

export function resolveDashboardAppTheme(
  anchor: PluginThemeRegistration | null,
  themes: readonly PluginThemeRegistration[],
  selection: DashboardAppTheme | null
): PluginThemeRegistration | null {
  if (!anchor?.contextRules || selection?.anchorId !== anchor.id) {
    return anchor
  }
  return (
    themes.find(
      (entry) =>
        entry.id === selection.themeId &&
        entry.pluginKey === anchor.pluginKey &&
        entry.base === anchor.base
    ) ?? anchor
  )
}

export function useDashboardAppThemeSync(
  isDashboard: boolean,
  anchorId: string | null,
  themeId: string | null
): DashboardAppTheme | null {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalAgentDashboardPopout === true
  )
  const [selection, setSelection] = useState<DashboardAppTheme | null>(null)

  useEffect(() => {
    if (isDashboard) {
      return window.api.dashboard?.onAppTheme(setSelection)
    }
    if (!enabled || !window.api.dashboard) {
      return
    }
    const publish = (): void => {
      void window.api.dashboard
        .publishAppTheme(anchorId && themeId ? { anchorId, themeId } : null)
        .catch(() => undefined)
    }
    const unsubscribe = window.api.dashboard.onSnapshotRequested(publish)
    publish()
    return unsubscribe
  }, [anchorId, enabled, isDashboard, themeId])

  return selection
}
