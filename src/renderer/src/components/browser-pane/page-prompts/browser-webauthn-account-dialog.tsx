import { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import type { BrowserWebAuthnAccountRequest } from '#shared/browser/prompts/browser-webauthn-account'
import { useBrowserPromptQueue, type BrowserPromptSource } from './use-browser-prompt-queue'

const BrowserWebAuthnAccountDialogSurface = lazy(() =>
  import('./browser-webauthn-account-dialog-surface').then((module) => ({
    default: module.BrowserWebAuthnAccountDialogSurface
  }))
)

const PASSKEY_ACCOUNT_PROMPTS: BrowserPromptSource<BrowserWebAuthnAccountRequest, string | null> = {
  listen: (onRequest, onClosed) => {
    const stopRequests = window.api.browser.onWebAuthnAccountRequest(onRequest)
    const stopClosures = window.api.browser.onWebAuthnAccountRequestClosed(({ requestId }) =>
      onClosed(requestId)
    )
    return () => {
      stopRequests()
      stopClosures()
    }
  },
  send: ({ requestId }, credentialId) =>
    window.api.browser.respondWebAuthnAccount({ requestId, credentialId }),
  refusal: null
}

export function BrowserWebAuthnAccountDialog(): React.JSX.Element | null {
  const { activeRequest, hasOpened, respondingRequestId, failed, respond } =
    useBrowserPromptQueue(PASSKEY_ACCOUNT_PROMPTS)

  if (!activeRequest && !hasOpened) {
    return null
  }

  return (
    <Suspense fallback={null}>
      <BrowserWebAuthnAccountDialogSurface
        activeRequest={activeRequest}
        respondingRequestId={respondingRequestId}
        failed={failed}
        respond={respond}
      />
    </Suspense>
  )
}
