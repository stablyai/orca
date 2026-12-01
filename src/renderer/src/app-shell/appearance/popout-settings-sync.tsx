import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { buildAppFontFamily } from './app-font-family'
import { applyStartupAppTheme, useAppThemePaint } from './use-app-theme-paint'
import { applyCodeFontSmoothing } from '@/lib/editor/appearance/code-font-smoothing'
import { useReduceVisualEffects } from '@/hooks/theme/use-reduce-visual-effects'

export function applyPopoutFonts(settings: GlobalSettings | null): void {
  document.documentElement.style.setProperty(
    '--app-font-family',
    buildAppFontFamily(settings?.appFontFamily)
  )
  applyCodeFontSmoothing(settings?.codeFontSmoothing)
}

/** Seeds this window's separate store synchronously to prevent an OS-theme flash before async appearance hydration. */
export function seedPopoutStartupSettings(): void {
  let startupSettings: GlobalSettings | null = null
  try {
    startupSettings = window.api.settings.getSync()
  } catch {
    // Async hydration in PopoutSettingsSync remains available if the startup read fails.
  }
  if (startupSettings) {
    useAppStore.setState({ settings: startupSettings })
  }
  applyStartupAppTheme(startupSettings)
  applyPopoutFonts(startupSettings)
}

export function PopoutSettingsSync(): null {
  const settings = useAppStore((state) => state.settings)
  useReduceVisualEffects(settings?.reduceVisualEffects)
  useAppThemePaint()

  useEffect(() => {
    let disposed = false
    // Shortcut overrides live in a separate keybinding file; main broadcasts edits to every window.
    const offKeybindingsChanged = window.api.keybindings?.onChanged((snapshot) =>
      useAppStore.getState().setKeybindingSnapshot(snapshot)
    )
    void useAppStore.getState().fetchKeybindings()
    const setSettings = (next: GlobalSettings): void => {
      if (!disposed) {
        useAppStore.setState({ settings: next })
      }
    }
    const offChanged = window.api.settings.onChanged((updates) => {
      const current = useAppStore.getState().settings
      if (current) {
        setSettings({ ...current, ...updates })
      }
    })
    void window.api.settings
      .get()
      .then(setSettings)
      .catch(() => undefined)
    return () => {
      disposed = true
      offChanged()
      offKeybindingsChanged?.()
    }
  }, [])

  useEffect(() => {
    applyPopoutFonts(settings)
  }, [settings])

  return null
}
