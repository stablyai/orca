import '../assets/renderer.css'

import { Suspense, useState } from 'react'
import { ignoreAnimationIterationEvents } from '@/app-shell/startup/ignore-animation-iteration-events'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import ReactDOM from 'react-dom/client'
import WebConnect from './pairing/WebConnect'
import { RecoverableRenderErrorBoundary } from '../components/error-boundaries/RecoverableRenderErrorBoundary'
import {
  readPairingLinkProblem,
  clearPairingInputFromAddressBar,
  decideWebPairingStartup,
  parseWebPairingInput,
  readPairingInputFromLocation
} from './pairing/web-pairing'
import {
  createStoredWebRuntimeEnvironment,
  readStoredWebRuntimeEnvironment,
  saveStoredWebRuntimeEnvironment
} from './pairing/web-runtime-environment'
import { installWebPreloadApi } from './web-preload-api'
import { initWebDeviceKeySupport } from './runtime/security/web-device-key-support'
import { startWebPresenceReporter } from './runtime/client/web-presence-reporter'
import { pairingRevisionOf, readKeylessPairingRevision } from './runtime/client/web-runtime-session'
import { WebPairingSecurityNotice } from './pairing/WebPairingSecurityNotice'
// Its listeners must attach before the keyboard router, which stops keys they need to see.
import '../lib/keyboard/keyboard-input-modality'
import { I18nProvider } from '../i18n/I18nProvider'
import { useTranslate } from '@/i18n/use-translate'
import { installOsFileDropCancellationGuard } from '../lib/files/drop/os-file-drop-cancellation-guard'
import { installBodyOverlayAttributes } from '../lib/overlay-interaction/body-overlay-attributes'
import { installAppKeyboardRouter } from '../lib/keyboard/app-keyboard-router'

const disposeOsFileDropGuard = installOsFileDropCancellationGuard()
import.meta.hot?.dispose(disposeOsFileDropGuard)
const disposeBodyOverlayAttributes = installBodyOverlayAttributes()
import.meta.hot?.dispose(disposeBodyOverlayAttributes)
installAppKeyboardRouter()
ignoreAnimationIterationEvents()
const stopWebPresenceReporter = startWebPresenceReporter()
import.meta.hot?.dispose(stopWebPresenceReporter)
// Why: a pairing link opened over this page changes only the hash, so the browser loads nothing.
const loadOpenedPairingLink = (): void => {
  const pairingInput = readPairingInputFromLocation(window.location)
  if (pairingInput && parseWebPairingInput(pairingInput)) {
    window.location.reload()
  }
}
window.addEventListener('hashchange', loadOpenedPairingLink)
import.meta.hot?.dispose(() => window.removeEventListener('hashchange', loadOpenedPairingLink))
const App = lazy(() => import('../App'))

type WebRootProps = {
  /** Revision of the saved pairing whose sign-in key was gone at page load; a newer pairing is usable. */
  keylessPairingRevision: number | null
}

function WebRoot({ keylessPairingRevision }: WebRootProps): React.JSX.Element {
  const [connectProps, setConnectProps] = useState(() => {
    const initialPairingInput = readPairingInputFromLocation(window.location)
    const stored = readStoredWebRuntimeEnvironment()
    const canUseSavedServer =
      stored !== null && pairingRevisionOf(stored) !== keylessPairingRevision
    const decision = decideWebPairingStartup({ initialPairingInput, storedEnvironment: stored })
    const hasPairingInput =
      decision.kind === 'auto-save-runtime-offer' ||
      decision.kind === 'confirm-replace-saved-server' ||
      (decision.kind === 'show-connect' && decision.initialPairingInput !== null)
    if (hasPairingInput) {
      clearPairingInputFromAddressBar()
    }
    // Only replace a usable saved server after WebConnect succeeds.
    if (decision.kind === 'auto-save-runtime-offer' && !canUseSavedServer) {
      saveStoredWebRuntimeEnvironment(
        createStoredWebRuntimeEnvironment({
          name: 'Orca Server',
          offer: decision.offer,
          previousEnvironment: stored
        })
      )
      return null
    }
    if (decision.kind === 'use-stored-environment' && canUseSavedServer) {
      return null
    }
    return {
      initialPairingInput: hasPairingInput ? initialPairingInput : null,
      pairingLinkProblem: hasPairingInput ? null : readPairingLinkProblem(window.location),
      confirmReplacingSavedServer: decision.kind === 'confirm-replace-saved-server',
      canKeepSavedServer: canUseSavedServer
    }
  })

  if (connectProps) {
    return <WebConnect {...connectProps} onConnected={() => setConnectProps(null)} />
  }

  installWebPreloadApi()
  return (
    <>
      <Suspense fallback={<div className="min-h-dvh bg-background" />}>
        <App />
      </Suspense>
      <WebPairingSecurityNotice />
    </>
  )
}

function WebRootBoundary(props: WebRootProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="web.root"
      surface="web-root"
      title={t('app.recoverableError.webTitle', 'Orca web hit a renderer error.')}
      description={t(
        'app.recoverableError.webDescription',
        'Retry the web client or reconnect to the paired runtime.'
      )}
    >
      <WebRoot {...props} />
    </RecoverableRenderErrorBoundary>
  )
}

// Why await: where a new pairing may be stored depends on what this browser can keep secret.
void initWebDeviceKeySupport()
  .then(readKeylessPairingRevision)
  .catch((error: unknown) => {
    console.warn('[web] Device key probe failed', error)
    return null
  })
  .then((keylessPairingRevision) => {
    ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
      <I18nProvider>
        <WebRootBoundary keylessPairingRevision={keylessPairingRevision} />
      </I18nProvider>
    )
  })
