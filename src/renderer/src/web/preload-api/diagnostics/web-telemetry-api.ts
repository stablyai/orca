import type { PreloadApi } from '../../../../../preload/api-types'

export function createWebTelemetryApi(): Partial<PreloadApi> {
  return {
    telemetryTrack: () => Promise.resolve(),
    telemetrySetOptIn: () => Promise.resolve(),
    telemetryGetConsentState: () =>
      Promise.resolve({ effective: 'disabled', reason: 'application_disabled' }),
    telemetryAcknowledgeBanner: () => Promise.resolve(),
    telemetryAssignBrowserExtensionsBanner: () => Promise.resolve({ status: 'not_enrolled' })
  }
}
