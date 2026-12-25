// Keep this literal: shared imports emit chunk requires the sandboxed preload cannot load.
export const PRELOAD_DOC_PREVIEW_NETWORK_BLOCKED_CHANNEL = 'docPreview:networkBlocked'

const OUTSIDE_URL = /^(?:https?|wss?):\/\//i

/** Report CSP-refused outside loads from the isolated world; the page cannot forge trusted violation events. */
export function installDocPreviewNetworkBlockReport(report: (blockedUrl: string) => void): void {
  document.addEventListener(
    'securitypolicyviolation',
    (event) => {
      if (event.isTrusted && OUTSIDE_URL.test(event.blockedURI)) {
        report(event.blockedURI)
      }
    },
    true
  )
}
