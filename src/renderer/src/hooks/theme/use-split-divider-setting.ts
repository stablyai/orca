import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import {
  clampNumber,
  DEFAULT_TERMINAL_DIVIDER_DARK,
  DEFAULT_TERMINAL_DIVIDER_LIGHT
} from '@/lib/terminal/appearance/terminal-theme'
import { selectTerminalTheme } from '../../../../shared/terminal-themes/terminal-theme-selection'

/**
 * Tab-group seams share the terminal divider settings. The default color stays unset so the
 * theme's split color shows.
 */
export function useSplitDividerSetting(): void {
  const systemPrefersDark = useSystemPrefersDark()
  // Why the terminal's variant, not the app mode: it is the one field Settings shows, and the one panes paint.
  const light = useAppStore((s) =>
    s.settings ? selectTerminalTheme(s.settings, systemPrefersDark).useLightVariant : false
  )
  const color = useAppStore((s) =>
    light ? s.settings?.terminalDividerColorLight : s.settings?.terminalDividerColorDark
  )
  const thickness = useAppStore((s) => s.settings?.terminalDividerThicknessPx)
  useEffect(() => {
    const style = document.documentElement.style
    const value = color?.trim()
    const fallback = light ? DEFAULT_TERMINAL_DIVIDER_LIGHT : DEFAULT_TERMINAL_DIVIDER_DARK
    if (value && value.toLowerCase() !== fallback && CSS.supports('color', value)) {
      style.setProperty('--split-divider-setting', value)
    } else {
      style.removeProperty('--split-divider-setting')
    }
  }, [color, light])
  useEffect(() => {
    const style = document.documentElement.style
    if (typeof thickness === 'number' && Number.isFinite(thickness)) {
      style.setProperty('--split-divider-thickness', `${clampNumber(thickness, 1, 32)}px`)
    } else {
      style.removeProperty('--split-divider-thickness')
    }
  }, [thickness])
}
