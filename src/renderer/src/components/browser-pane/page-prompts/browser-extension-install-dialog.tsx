import { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { BrowserExtensionInstallPromptRequest } from '#shared/browser/extensions/browser-extension-webstore'
import { useBrowserPromptQueue, type BrowserPromptSource } from './use-browser-prompt-queue'

const BrowserExtensionInstallDialogSurface = lazy(() =>
  import('./browser-extension-install-dialog-surface').then((module) => ({
    default: module.BrowserExtensionInstallDialogSurface
  }))
)

const EXTENSION_INSTALL_PROMPTS: BrowserPromptSource<
  BrowserExtensionInstallPromptRequest,
  boolean
> = {
  listen: (onRequest, onClosed) => {
    const stopRequests = window.api.browser.onExtensionInstallPrompt((request) => {
      // The data import asks about these itself.
      if (!request.importReview) {
        onRequest(request)
      }
    })
    const stopClosures = window.api.browser.onExtensionInstallPromptClosed(({ requestId }) =>
      onClosed(requestId)
    )
    return () => {
      stopRequests()
      stopClosures()
    }
  },
  send: ({ requestId }, accepted) =>
    window.api.browser.respondExtensionInstallPrompt({ requestId, accepted }),
  refusal: false
}

/** Orca's confirmation for store installs and store-page removals; main waits on the answer. */
export function BrowserExtensionInstallDialog(): React.JSX.Element | null {
  const { activeRequest, hasOpened, respondingRequestId, failed, respond } =
    useBrowserPromptQueue(EXTENSION_INSTALL_PROMPTS)

  if (!activeRequest && !hasOpened) {
    return null
  }

  return (
    <Suspense fallback={null}>
      <BrowserExtensionInstallDialogSurface
        activeRequest={activeRequest}
        respondingRequestId={respondingRequestId}
        failed={failed}
        respond={respond}
      />
    </Suspense>
  )
}
