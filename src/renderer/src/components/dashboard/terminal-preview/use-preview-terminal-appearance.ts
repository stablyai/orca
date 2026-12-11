import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { composeActiveTerminalTheme } from '@/components/terminal-pane/appearance/terminal-appearance'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import { useForcedColorsPalette } from '@/hooks/theme/use-forced-colors-palette'
import {
  resolveEffectiveTerminalAppearance,
  terminalSettingsUnderForcedColors
} from '@/lib/terminal/appearance/terminal-theme'
import type { ITheme } from '@xterm/xterm'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

export type PreviewTerminalAppearance = {
  terminalTheme: ITheme | null
  terminalMode: 'dark' | 'light'
  terminalForcedColors: boolean
}

/** The preview's resolved terminal theme, following OS dark mode and forced colors. */
export function usePreviewTerminalAppearance(
  settings: GlobalSettings | null
): PreviewTerminalAppearance {
  const systemPrefersDark = useSystemPrefersDark()
  const forcedColors = useForcedColorsPalette()
  const {
    terminalTheme: composedTheme,
    terminalMode,
    terminalForcedColors
  } = useMemo(() => {
    if (!settings) {
      return { terminalTheme: null, terminalMode: 'dark' as const, terminalForcedColors: false }
    }
    const appearance = resolveEffectiveTerminalAppearance(settings, systemPrefersDark, forcedColors)
    const theme = composeActiveTerminalTheme(
      appearance.theme,
      terminalSettingsUnderForcedColors(settings, appearance)
    )
    return {
      terminalTheme: theme,
      terminalMode: appearance.mode,
      terminalForcedColors: appearance.forcedColors
    }
  }, [settings, systemPrefersDark, forcedColors])
  // Settings arrive as cloned snapshots; compare theme values before reapplying.
  const retainTheme = useShallow((theme: ITheme | null) => theme)
  return { terminalTheme: retainTheme(composedTheme), terminalMode, terminalForcedColors }
}
