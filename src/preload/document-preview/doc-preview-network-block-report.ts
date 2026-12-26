import { DOC_PREVIEW_CONTENT_SECURITY_POLICY } from '../../shared/document-preview/doc-preview-content-security-policy'

// Keep this literal: shared imports emit chunk requires the sandboxed preload cannot load.
export const PRELOAD_DOC_PREVIEW_NETWORK_BLOCKED_CHANNEL = 'docPreview:networkBlocked'

const OUTSIDE_URL = /^(?:https?|wss?):\/\//i

/** Report CSP-refused outside loads from the isolated world; the page cannot forge trusted violation events. */
export function installDocPreviewNetworkBlockReport(report: (blockedOrigin: string) => void): void {
  const onViolation = (event: SecurityPolicyViolationEvent): void => {
    // A page's own policy fires its own event for the same refused load.
    if (
      event.isTrusted &&
      event.originalPolicy === DOC_PREVIEW_CONTENT_SECURITY_POLICY &&
      OUTSIDE_URL.test(event.blockedURI)
    ) {
      report(new URL(event.blockedURI).origin)
    }
  }
  // Capture on window, ahead of the page's own listeners, so it cannot stop the event first.
  const listen = (): void => window.addEventListener('securitypolicyviolation', onViolation, true)
  listen()
  // document.open() strips every listener as it empties the document; re-adding a live one is a no-op.
  new MutationObserver(listen).observe(document, { childList: true })
}
