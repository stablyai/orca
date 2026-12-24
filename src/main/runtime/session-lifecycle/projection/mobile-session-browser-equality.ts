import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { sameRuntimeBrowserPlacement } from '../../../../shared/browser/client-hosting/runtime-browser-placement'
import { browserLoadErrorsEqual } from '../../../../shared/browser/navigation/browser-load-failure'

// JSON equality depended on key order and discarded undefined; compare client-visible fields structurally.
export function headlessBrowserTabsUnchanged(
  live: RuntimeMobileSessionBrowserTab[],
  existing: RuntimeMobileSessionBrowserTab[]
): boolean {
  if (live.length !== existing.length) {
    return false
  }
  return live.every((tab, index) => {
    const prev = existing[index]
    return (
      tab.id === prev.id &&
      tab.title === prev.title &&
      tab.url === prev.url &&
      tab.loading === prev.loading &&
      tab.initializationState === prev.initializationState &&
      tab.canGoBack === prev.canGoBack &&
      tab.canGoForward === prev.canGoForward &&
      (tab.faviconUrl ?? null) === (prev.faviconUrl ?? null) &&
      tab.audible === prev.audible &&
      tab.audioMuted === prev.audioMuted &&
      tab.agentDriving === prev.agentDriving &&
      tab.agentDrivingActivityId === prev.agentDrivingActivityId &&
      tab.browserProfileId === prev.browserProfileId &&
      tab.executionHostKey === prev.executionHostKey &&
      ((tab.placement === undefined && prev.placement === undefined) ||
        (tab.placement !== undefined &&
          prev.placement !== undefined &&
          sameRuntimeBrowserPlacement(tab.placement, prev.placement))) &&
      tab.isActive === prev.isActive &&
      (tab.isPinned ?? false) === (prev.isPinned ?? false) &&
      (tab.color ?? null) === (prev.color ?? null) &&
      browserLoadErrorsEqual(tab.loadError, prev.loadError) &&
      browserCertificateFailuresEqual(tab.certificateFailure, prev.certificateFailure)
    )
  })
}

export function browserCertificateFailuresEqual(
  a: RuntimeMobileSessionBrowserTab['certificateFailure'],
  b: RuntimeMobileSessionBrowserTab['certificateFailure']
): boolean {
  const left = a ?? null
  const right = b ?? null
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  return (
    left.challengeId === right.challengeId &&
    left.browserPageId === right.browserPageId &&
    left.errorCode === right.errorCode &&
    left.error === right.error &&
    left.origin === right.origin &&
    left.displayHost === right.displayHost &&
    left.canProceed === right.canProceed &&
    left.observedAt === right.observedAt
  )
}
