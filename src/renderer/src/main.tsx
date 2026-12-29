// Install the import-free hook before react-dom reads it during evaluation; the observer below wraps a per-commit property and can load later.
import './diagnostics/react-commits/react-devtools-commit-hook-shim'
import './diagnostics/react-commits/react-commit-cascade-observer'
import './assets/renderer.css'

import { StrictMode, Suspense } from 'react'
import App from './App'
import { lazyWithRetry as lazy } from './app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from './components/error-boundaries/RecoverableRenderErrorBoundary'
import { installRendererCrashDiagnostics } from './diagnostics/crash-reporting/crash-diagnostics'
import { recordRendererCrashBreadcrumb } from './diagnostics/crash-reporting/crash-breadcrumb-recorder'
import { installAutomationHostDiagnostic } from './components/automations/hosts/automation-host-diagnostics'
import {
  applyCachedPluginAppTheme,
  applyDocumentTheme,
  readCachedPluginAppTheme
} from './app-shell/appearance/document-theme'
import { installFocusedHostGestureWake } from './runtime/rpc/calls/focused-host-gesture-wake'
import { installRelayedWslHostStatuses } from './runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-status-install'
import { installAppKeyboardRouter } from './lib/keyboard/app-keyboard-router'
import { installOwnerNoticeSound } from './attention/owner-notice-sound'
import { I18nProvider } from './i18n/I18nProvider'
import { useTranslate } from './i18n/use-translate'
import { getOrCreateRendererRoot } from './app-shell/startup/react-renderer-root'
import { isActivityWindow, isBotWindow } from './lib/workspace/ownership/window-ownership-client'
import { SkillWarningPreviewLauncher } from './components/skills/installation/preview/SkillWarningPreviewLauncher'
import { installBrowserClientPageRenderer } from './components/browser-pane/host-guest/client-pages/browser-client-page-renderer-installation'
import { registerBrowserClientPageGuestMessageHandler } from './components/browser-pane/host-guest/client-pages/browser-client-page-retained-elements'
import { handleGuestWindowCloseMessage } from './components/browser-pane/host-guest/lifecycle/browser-page-window-close'
import { installOsFileDropCancellationGuard } from './lib/files/drop/os-file-drop-cancellation-guard'
import { installBodyOverlayAttributes } from './lib/overlay-interaction/body-overlay-attributes'
import { applyWindowMaterialToDocument } from './app-shell/appearance/window-material-runtime'
import {
  trackPageFocusLossForTerminalIme,
  trackWindowMoveTerminalFocusRelease
} from './components/terminal-pane/input/focus/regular-terminal-focus-ownership'

const disposeOsFileDropGuard = installOsFileDropCancellationGuard()
import.meta.hot?.dispose(disposeOsFileDropGuard)
const disposeBodyOverlayAttributes = installBodyOverlayAttributes()
import.meta.hot?.dispose(disposeBodyOverlayAttributes)
recordRendererCrashBreadcrumb('renderer_bootstrap_started', { dev: import.meta.env.DEV })
installRendererCrashDiagnostics()
const disposeFocusedHostGestureWake = installFocusedHostGestureWake()
import.meta.hot?.dispose(disposeFocusedHostGestureWake)
const disposeRelayedWslHostStatuses = installRelayedWslHostStatuses()
import.meta.hot?.dispose(disposeRelayedWslHostStatuses)
installAppKeyboardRouter()
installOwnerNoticeSound()
installAutomationHostDiagnostic()
// Track from startup: a browser page can take focus before the lazy terminal chunk mounts.
trackPageFocusLossForTerminalIme()
trackWindowMoveTerminalFocusRelease()

applyWindowMaterialToDocument()
const cachedPluginTheme = readCachedPluginAppTheme()
applyDocumentTheme(cachedPluginTheme?.base ?? 'system', { disableTransitions: false })
if (cachedPluginTheme) {
  applyCachedPluginAppTheme(cachedPluginTheme)
}
registerBrowserClientPageGuestMessageHandler(handleGuestWindowCloseMessage)
const browserClientPageRenderer = installBrowserClientPageRenderer()
import.meta.hot?.dispose(() => browserClientPageRenderer?.dispose())

const ActivityWindowApp = lazy(() => import('./app-shell/activity-window/ActivityWindowApp'))

function recoverMissingRendererRoot(): HTMLElement {
  recordRendererCrashBreadcrumb('renderer_root_missing')
  const body = document.body
  if (
    window.location.protocol !== 'file:' ||
    !document.documentElement.classList.contains('native-shell') ||
    !body ||
    body.childElementCount > 0 ||
    body.textContent?.trim()
  ) {
    throw new Error('Renderer root element not found.')
  }

  // A partial desktop page can load the entry module but omit its empty mount point.
  const container = document.createElement('div')
  container.id = 'root'
  return body.appendChild(container)
}

const rootElement = document.getElementById('root') ?? recoverMissingRendererRoot()

function RendererRoot(): React.JSX.Element {
  const t = useTranslate()
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="app.root"
      surface="app-root"
      title={t('app.recoverableError.rootTitle', 'Orca hit a renderer error.')}
      description={t(
        'app.recoverableError.rootDescription',
        'The app shell could not finish rendering. Retry to remount it, or relaunch Orca if the error persists.'
      )}
    >
      {isActivityWindow() ? (
        <Suspense fallback={null}>
          <ActivityWindowApp />
        </Suspense>
      ) : (
        <>
          <App />
          <SkillWarningPreviewLauncher />
        </>
      )}
    </RecoverableRenderErrorBoundary>
  )
}

getOrCreateRendererRoot(rootElement, import.meta.hot?.data).render(
  <StrictMode>
    <I18nProvider>
      <RendererRoot />
    </I18nProvider>
  </StrictMode>
)
recordRendererCrashBreadcrumb('renderer_bootstrap_rendered')
// Only lag-capture scripts drive this probe, long after boot.
void import('./diagnostics/typing-latency/diagnostic')
  .then(({ installTypingLatencyDiagnostic }) => installTypingLatencyDiagnostic())
  .catch(() => {})

if (isBotWindow()) {
  // Bot windows open straight to Home Chat; warm the lazy chat chunk in parallel with IPC hydration.
  void import('./components/native-chat/NativeChatView').catch(() => {})
}
