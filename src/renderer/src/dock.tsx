// The Bot Dock window's renderer: its own React root on the shared preload, fed by the main window.
import './assets/renderer.css'

import { StrictMode, useEffect } from 'react'
import { BotDockRoot } from './components/bot-dock/BotDockRoot'
import { applyStartupAppTheme, useAppThemePaint } from './app-shell/appearance/use-app-theme-paint'
import { buildAppFontFamily } from './app-shell/appearance/app-font-family'
import { I18nProvider } from './i18n/I18nProvider'
import { useAppStore } from './store/index'
import { useAppStoreKey } from './store/use-app-store-keys'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getOrCreateRendererRoot } from './app-shell/startup/react-renderer-root'
import { useReduceVisualEffects } from './hooks/theme/use-reduce-visual-effects'

function applyDockFonts(settings: GlobalSettings | null): void {
  document.documentElement.style.setProperty(
    '--app-font-family',
    buildAppFontFamily(settings?.appFontFamily)
  )
}

// Seed the store before the first paint so the dock never flashes the OS theme.
let startupSettings: GlobalSettings | null = null
try {
  startupSettings = window.api.settings.getSync()
} catch {
  // The async read below still hydrates it.
}
if (startupSettings) {
  useAppStore.setState({ settings: startupSettings })
}
applyStartupAppTheme(startupSettings)
applyDockFonts(startupSettings)
// The window is see-through; only the dock's own card is painted.
document.documentElement.style.background = 'transparent'
document.body.style.background = 'transparent'

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('Bot Dock root element not found.')
}

function DockSettingsSync(): null {
  const settings = useAppStoreKey('settings')
  useReduceVisualEffects(settings?.reduceVisualEffects)
  useAppThemePaint()
  useEffect(() => {
    let disposed = false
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
    }
  }, [])
  useEffect(() => {
    applyDockFonts(settings)
  }, [settings])
  return null
}

getOrCreateRendererRoot(rootElement, import.meta.hot?.data).render(
  <StrictMode>
    <I18nProvider>
      <DockSettingsSync />
      <BotDockRoot />
    </I18nProvider>
  </StrictMode>
)
