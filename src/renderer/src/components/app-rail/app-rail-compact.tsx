import { PanelLeftDashed } from 'lucide-react'
import { useAppStore } from '@/store'
import { trackAppRailAutoHideToggled } from './app-rail-telemetry'
import type { AppRailCustomizeRow } from './app-rail-menu-focus'

/** Toolbar stacking: the compact pill hugs its groups top-to-bottom; docked and full-height auto-hide push them apart. */
export function appRailToolbarClass(compact: boolean): string {
  return compact
    ? 'flex min-h-0 flex-col items-center gap-1.5 overflow-y-auto py-2'
    : 'flex min-h-0 flex-1 flex-col items-center justify-between overflow-hidden pt-2 pb-1'
}

/** Item spacing inside each toolbar group: tight in the compact pill, roomy otherwise. */
export function appRailGroupClass(compact: boolean): string {
  return compact ? 'flex flex-col items-center gap-1.5' : 'flex flex-col items-center gap-3.5'
}

/** The rail's own settings as Customize menu rows: auto-hide, then the compact floating pill opt-in below it. */
export function appRailSettingCustomizeRows(
  autoHideLabel: string,
  compactFloatingLabel: string,
  autoHide: boolean,
  compactAutoHide: boolean
): AppRailCustomizeRow[] {
  return [
    {
      id: 'autoHide',
      label: autoHideLabel,
      icon: <PanelLeftDashed className="size-3.5" aria-hidden />,
      shown: autoHide,
      separatorBefore: true,
      onToggle: () => {
        trackAppRailAutoHideToggled(!autoHide, 'customize_menu')
        void useAppStore.getState().updateSettings({ appRailAutoHide: !autoHide })
      }
    },
    {
      id: 'compactAutoHide',
      label: compactFloatingLabel,
      icon: <PanelLeftDashed className="size-3.5" aria-hidden />,
      shown: compactAutoHide,
      onToggle: () =>
        void useAppStore.getState().updateSettings({ appRailCompactAutoHide: !compactAutoHide })
    }
  ]
}
