import { useEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import {
  DEFAULT_TERMINAL_DIVIDER_DARK,
  DEFAULT_TERMINAL_DIVIDER_LIGHT
} from '@/lib/terminal/appearance/terminal-theme'
import { paintableColor } from '#shared/terminal-themes/terminal-color-overrides'
import { selectTerminalTheme } from '../../../../shared/terminal-themes/terminal-theme-selection'

/**
 * A divider color changed from its default also paints tab-group splits, above any theme token;
 * the default stays unset so the built-in 3:1 split color (or the theme's) shows.
 */
export function useSplitDividerSetting(): void {
  const systemPrefersDark = useSystemPrefersDark()
  // Why the terminal's variant, not the app mode: it is the one field Settings shows, and the one panes paint.
  const light = useAppStoreKey('settings', (settings) =>
    settings ? selectTerminalTheme(settings, systemPrefersDark).useLightVariant : false
  )
  const color = useAppStoreKey('settings', (settings) =>
    light ? settings?.terminalDividerColorLight : settings?.terminalDividerColorDark
  )
  useEffect(() => {
    const style = document.documentElement.style
    const value = paintableColor(color ?? '')
    const fallback = light ? DEFAULT_TERMINAL_DIVIDER_LIGHT : DEFAULT_TERMINAL_DIVIDER_DARK
    if (value && value.toLowerCase() !== fallback) {
      style.setProperty('--split-divider-setting', value)
    } else {
      style.removeProperty('--split-divider-setting')
    }
  }, [color, light])
}
