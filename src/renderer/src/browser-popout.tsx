// Install the import-free hook before react-dom reads it during evaluation; the observer below wraps a per-commit property and can load later.
import './diagnostics/react-commits/react-devtools-commit-hook-shim'
import './diagnostics/react-commits/react-commit-cascade-observer'
import './assets/main.css'

import { StrictMode, useEffect } from 'react'
import { BrowserPopoutRoot } from './components/browser-pane/popout/BrowserPopoutRoot'
import { installBrowserPopoutIntentForwarding } from './components/browser-pane/popout/browser-popout-store'
import { RecoverableRenderErrorBoundary } from './components/error-boundaries/RecoverableRenderErrorBoundary'
import { installRendererCrashDiagnostics } from './diagnostics/crash-reporting/crash-diagnostics'
import { recordRendererCrashBreadcrumb } from './diagnostics/crash-reporting/crash-breadcrumb-recorder'
import {
  PopoutSettingsSync,
  seedPopoutStartupSettings
} from './app-shell/appearance/popout-settings-sync'
import { I18nProvider } from './i18n/I18nProvider'
import { useTranslate } from './i18n/use-translate'
import { getOrCreateRendererRoot } from './app-shell/startup/react-renderer-root'
import { setReactCommitCascadeRendererSurface } from './diagnostics/react-commits/react-commit-cascade-telemetry'
import { installOsFileDropCancellationGuard } from './lib/files/drop/os-file-drop-cancellation-guard'
import { installBodyOverlayAttributes } from './lib/overlay-interaction/body-overlay-attributes'

const disposeOsFileDropGuard = installOsFileDropCancellationGuard()
import.meta.hot?.dispose(disposeOsFileDropGuard)
const disposeBodyOverlayAttributes = installBodyOverlayAttributes()
import.meta.hot?.dispose(disposeBodyOverlayAttributes)
recordRendererCrashBreadcrumb('browser_popout_bootstrap_started', { dev: import.meta.env.DEV })
installRendererCrashDiagnostics('browser-popout')
setReactCommitCascadeRendererSurface('browser-popout')

seedPopoutStartupSettings()
installBrowserPopoutIntentForwarding()

const rootElement = document.getElementById('root')
const pageId = new URLSearchParams(window.location.search).get('pageId')
if (!rootElement || !pageId) {
  recordRendererCrashBreadcrumb('browser_popout_root_missing')
  throw new Error('Browser popout root element or page id not found.')
}

function PopoutRoot({ pageId }: { pageId: string }): React.JSX.Element {
  const t = useTranslate()
  useEffect(() => {
    document.title = t('native.dialog.browserPopoutTitle', 'Orca Browser')
  }, [t])
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="browser-popout.root"
      surface="browser-popout"
      title={t('browser.popout.errorTitle', 'This browser window hit an error.')}
      description={t(
        'browser.popout.errorDescription',
        'Retry to remount it, or close the window to return the page to its tab.'
      )}
    >
      <BrowserPopoutRoot pageId={pageId} />
    </RecoverableRenderErrorBoundary>
  )
}

getOrCreateRendererRoot(rootElement, import.meta.hot?.data).render(
  <StrictMode>
    <I18nProvider>
      <PopoutSettingsSync />
      <PopoutRoot pageId={pageId} />
    </I18nProvider>
  </StrictMode>
)
recordRendererCrashBreadcrumb('browser_popout_bootstrap_rendered')
