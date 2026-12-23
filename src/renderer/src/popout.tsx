// Install the import-free hook before react-dom reads it during evaluation; the observer below wraps a per-commit property and can load later.
import './diagnostics/react-commits/react-devtools-commit-hook-shim'
import './diagnostics/react-commits/react-commit-cascade-observer'
import './assets/renderer.css'

import { StrictMode, useEffect } from 'react'
import { getBuiltInAppIconUrl } from './components/settings/appearance/app-icon-urls'
import { useDashboardPopoutCloseShortcut } from './components/dashboard-popout/use-dashboard-popout-close-shortcut'
import { DashboardPopoutRoot } from './components/dashboard-popout/DashboardPopoutRoot'
import { RecoverableRenderErrorBoundary } from './components/error-boundaries/RecoverableRenderErrorBoundary'
import { installRendererCrashDiagnostics } from './diagnostics/crash-reporting/crash-diagnostics'
import { recordRendererCrashBreadcrumb } from './diagnostics/crash-reporting/crash-breadcrumb-recorder'
import { applyStartupAppTheme, useAppThemePaint } from './app-shell/appearance/use-app-theme-paint'
import { buildAppFontFamily } from './app-shell/appearance/app-font-family'
import { applyCodeFontSmoothing } from './lib/editor/appearance/code-font-smoothing'
import { I18nProvider } from './i18n/I18nProvider'
import { useTranslate } from './i18n/use-translate'
import { useAppStore } from './store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getOrCreateRendererRoot } from './app-shell/startup/react-renderer-root'
import { setReactCommitCascadeRendererSurface } from './diagnostics/react-commits/react-commit-cascade-telemetry'
import { installOsFileDropCancellationGuard } from './lib/files/drop/os-file-drop-cancellation-guard'
import { installBodyOverlayAttributes } from './lib/overlay-interaction/body-overlay-attributes'
import { useReduceVisualEffects } from './hooks/theme/use-reduce-visual-effects'

const disposeOsFileDropGuard = installOsFileDropCancellationGuard()
import.meta.hot?.dispose(disposeOsFileDropGuard)
const disposeBodyOverlayAttributes = installBodyOverlayAttributes()
import.meta.hot?.dispose(disposeBodyOverlayAttributes)
// Each popout has a separate React root/DOM/JS context; run full renderer bootstrap despite sharing preload/window.api.
recordRendererCrashBreadcrumb('popout_bootstrap_started', { dev: import.meta.env.DEV })
installRendererCrashDiagnostics('dashboard-popout')
setReactCommitCascadeRendererSurface('dashboard-popout')

function applyPopoutFonts(settings: GlobalSettings | null): void {
  document.documentElement.style.setProperty(
    '--app-font-family',
    buildAppFontFamily(settings?.appFontFamily)
  )
  applyCodeFontSmoothing(settings?.codeFontSmoothing)
}

// Seed this separate store synchronously to prevent OS-theme flash before async appearance hydration.
let startupSettings: GlobalSettings | null = null
try {
  startupSettings = window.api.settings.getSync()
} catch {
  // Async hydration below remains available if the startup read fails.
}
if (startupSettings) {
  useAppStore.setState({ settings: startupSettings })
}
applyStartupAppTheme(startupSettings)
applyPopoutFonts(startupSettings)

const rootElement = document.getElementById('root')
if (!rootElement) {
  recordRendererCrashBreadcrumb('popout_root_missing')
  throw new Error('Pop-out root element not found.')
}

function PopoutSettingsSync(): null {
  const settings = useAppStoreKey('settings')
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

const about = new URLSearchParams(window.location.search)

function AboutRoot(): React.JSX.Element {
  const t = useTranslate()
  const appIcon = useAppStoreKey('settings', (settings) => settings?.appIcon)
  useDashboardPopoutCloseShortcut()
  useEffect(() => {
    document.title = t('menu.about', 'About Orca')
  }, [t])
  return (
    <main className="flex h-screen flex-col overflow-auto scrollbar-sleek bg-background p-6 text-center text-foreground">
      <div className="my-auto flex flex-col items-center gap-2">
        <img className="size-20" src={getBuiltInAppIconUrl(appIcon)} alt="" />
        <h1 className="text-lg font-semibold">{about.get('name')}</h1>
        <p className="select-text text-sm text-muted-foreground">{about.get('version')}</p>
        <p className="select-text text-sm">{about.get('gpu')}</p>
      </div>
    </main>
  )
}

function PopoutRoot(): React.JSX.Element {
  const t = useTranslate()
  useEffect(() => {
    document.title = t('auto.main.window.dashboard.popout.window.title', 'Orca Agent Dashboard')
  }, [t])
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="dashboard-popout.root"
      surface="dashboard-popout"
      title={t('dashboardPopout.recoverableError.title', 'Orca dashboard hit an error.')}
      description={t(
        'dashboardPopout.recoverableError.description',
        'The dashboard could not finish rendering. Retry to remount it, or reopen it.'
      )}
    >
      <DashboardPopoutRoot />
    </RecoverableRenderErrorBoundary>
  )
}

getOrCreateRendererRoot(rootElement, import.meta.hot?.data).render(
  <StrictMode>
    <I18nProvider>
      <PopoutSettingsSync />
      {window.api.ownership?.windowKind === 'about' ? <AboutRoot /> : <PopoutRoot />}
    </I18nProvider>
  </StrictMode>
)
recordRendererCrashBreadcrumb('popout_bootstrap_rendered')
