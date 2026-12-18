import './assets/main.css'

import { StrictMode, useEffect } from 'react'
import { TrayAgentPanel } from './components/tray-agent-panel/TrayAgentPanel'
import { applyStartupAppTheme, useAppThemePaint } from './app-shell/appearance/use-app-theme-paint'
import { buildAppFontFamily } from './app-shell/appearance/app-font-family'
import { I18nProvider } from './i18n/I18nProvider'
import { useAppStore } from './store/index'
import { useAppStoreKey } from './store/use-app-store-keys'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getOrCreateRendererRoot } from './app-shell/startup/react-renderer-root'
import { useReduceVisualEffects } from './hooks/theme/use-reduce-visual-effects'

// The panel has its own React root and store; seed settings synchronously so the theme never flashes.
let startupSettings: GlobalSettings | null = null
try {
  startupSettings = window.api.settings.getSync()
} catch {
  // Async hydration below still applies the theme.
}
if (startupSettings) {
  useAppStore.setState({ settings: startupSettings })
}
applyStartupAppTheme(startupSettings)

function applyPanelFont(settings: GlobalSettings | null): void {
  document.documentElement.style.setProperty(
    '--app-font-family',
    buildAppFontFamily(settings?.appFontFamily)
  )
}
applyPanelFont(startupSettings)

function PanelSettingsSync(): null {
  const settings = useAppStoreKey('settings')
  useReduceVisualEffects(settings?.reduceVisualEffects)
  useAppThemePaint()

  useEffect(() => {
    let disposed = false
    const offChanged = window.api.settings.onChanged((updates) => {
      const current = useAppStore.getState().settings
      if (current && !disposed) {
        useAppStore.setState({ settings: { ...current, ...updates } })
      }
    })
    void window.api.settings
      .get()
      .then((next) => {
        if (!disposed) {
          useAppStore.setState({ settings: next })
        }
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      offChanged()
    }
  }, [])

  useEffect(() => {
    applyPanelFont(settings)
  }, [settings])

  return null
}

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('Tray panel root element not found.')
}

getOrCreateRendererRoot(rootElement, import.meta.hot?.data).render(
  <StrictMode>
    <I18nProvider>
      <PanelSettingsSync />
      <TrayAgentPanel />
    </I18nProvider>
  </StrictMode>
)
