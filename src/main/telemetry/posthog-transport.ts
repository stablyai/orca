import { arch as osArch, platform as osPlatform, release as osRelease } from 'node:os'
import type * as PostHogSdk from 'posthog-node'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { DESKTOP_TELEMETRY_HOST } from '#shared/backend/desktop-http-contract'
import { getMainHttpClient } from '../network/http-client'
import type {
  CommonProps,
  DesktopCoreOwnerTelemetryMark,
  EventName
} from '../../shared/telemetry/telemetry-event-classification'
import { recordSharingAtLaunch, resolveConsent, type ConsentState } from './consent'
import type { Store } from '../persistence/loading-store/store'
import { onTeamCapabilitiesInvalidated } from '../orca-profiles/cloud-auth/active-team-capabilities'

const OPT_OUT_CAPTURE_ENQUEUE_TIMEOUT_MS = 1_000
export const POSTHOG_FLUSH_AT = 20
export const POSTHOG_FLUSH_INTERVAL_MS = 10_000

export type TelemetryFetchTransport = {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  disableCompression?: boolean
}

let customTransport: TelemetryFetchTransport | null = null

export function setTelemetryFetchTransport(transport: TelemetryFetchTransport | null): void {
  customTransport = transport
}

export function buildCommonProps(
  installId: string,
  sid: string,
  channel: 'stable' | 'rc',
  desktopCoreOwner?: DesktopCoreOwnerTelemetryMark
): CommonProps {
  // Let authoritative max(64) validation drop overlong versions; truncation would hide invalid data.
  return {
    app_version: getAppEnvironment().getVersion(),
    platform: osPlatform(),
    arch: osArch(),
    os_release: osRelease(),
    install_id: installId,
    session_id: sid,
    orca_channel: channel,
    ...(desktopCoreOwner ? { desktop_core_owner: desktopCoreOwner } : {})
  }
}

export function waitForCaptureEnqueue(
  client: PostHogSdk.PostHog,
  event: EventName,
  uuid: string
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let stopListening: (() => void) | null = null
    let timeout: ReturnType<typeof setTimeout> | null = null

    const settle = (enqueued: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      if (timeout) {
        clearTimeout(timeout)
      }
      stopListening?.()
      resolve(enqueued)
    }

    // Node SDK capture enqueues asynchronously; observe its event before opting out.
    stopListening = client.on('capture', (payload: unknown) => {
      if (!payload || typeof payload !== 'object') {
        return
      }
      if (
        'event' in payload &&
        payload.event === event &&
        'uuid' in payload &&
        payload.uuid === uuid
      ) {
        settle(true)
      }
    })

    timeout = setTimeout(() => settle(false), OPT_OUT_CAPTURE_ENQUEUE_TIMEOUT_MS)
  })
}

/** Reapply SDK opt-out each boot for disabled users. Keep pending-banner SDK enabled so the direct Turn Off capture can enqueue before optOut. */
export function shouldOptOutSdkAtInit(consent: ConsentState): boolean {
  return consent.effective === 'disabled'
}

let sdk: typeof PostHogSdk | null = null
let sdkLoad: Promise<void> | null = null

// The SDK is bundled into its own lazy chunk; loading it at startup costs ~58ms before any window (#35752).
export function loadPostHogSdk(): Promise<void> {
  return (sdkLoad ??= import('posthog-node').then((module) => {
    sdk = module
  }))
}

export const isPostHogSdkLoaded = (): boolean => sdk !== null

export function createPostHogClient(writeKey: string, consent: ConsentState): PostHogSdk.PostHog {
  if (!sdk) {
    throw new Error('PostHog SDK is not loaded')
  }
  const optOutAtInit = shouldOptOutSdkAtInit(consent)
  const activeTransport = customTransport
  const client = new sdk.PostHog(writeKey, {
    host: DESKTOP_TELEMETRY_HOST,
    isServer: false,
    defaultOptIn: !optOutAtInit,
    flushAt: POSTHOG_FLUSH_AT,
    flushInterval: POSTHOG_FLUSH_INTERVAL_MS,
    // Disable SDK GeoIP/IP enrichment to keep the wire inside the declared allow-list.
    disableGeoip: true,
    ...(activeTransport?.disableCompression ? { disableCompression: true } : {}),
    // Increase offline buffer from 1000 to 5000; overflow drops oldest events.
    maxQueueSize: 5000,
    // The SDK's default global fetch skips the desktop session's proxy; resolved per send.
    // Omit credentials so the desktop session never attaches its cookies to telemetry.
    fetch: (url, options) =>
      activeTransport
        ? activeTransport.fetch(url, { ...options, credentials: 'omit' })
        : getMainHttpClient().fetch(url, { ...options, credentials: 'omit' })
  })
  client.on('error', (error: unknown) => {
    console.warn('[telemetry] PostHog client error:', error)
  })

  if (optOutAtInit) {
    client.optOut()
  }
  return client
}

/** Keeps an initialized PostHog client's opt-state aligned with live cloud teamPolicy.disableTelemetry updates. */
export function observeTeamPolicyConsentSync(args: {
  getClient: () => PostHogSdk.PostHog | null
  /** Null once telemetry is shutting down or has no store. */
  getStore: () => Store | null
  isStartDeferred: () => boolean
  onTelemetryEnabled: () => void
  onTelemetryDisabled?: () => void
}): () => void {
  const readConsent = (): ConsentState | null => {
    const store = args.getStore()
    return store ? resolveConsent(store.getSettings()) : null
  }
  let lastEffective = readConsent()?.effective
  const sync = (): void => {
    const store = args.getStore()
    if (!store) {
      return
    }
    // Stamp the off/on change before anything can send, so days from while sharing was off stay unsent.
    recordSharingAtLaunch(store)
    const consent = resolveConsent(store.getSettings())
    const becameEnabled = consent.effective === 'enabled' && lastEffective !== 'enabled'
    lastEffective = consent.effective
    if (consent.effective !== 'enabled') {
      args.onTelemetryDisabled?.()
    }
    const client = args.getClient()
    if (!client) {
      // Capabilities invalidate on every session refresh; only a real change re-admits listeners.
      if (args.isStartDeferred() && becameEnabled) {
        args.onTelemetryEnabled()
      }
      return
    }
    const shouldOptOut = shouldOptOutSdkAtInit(consent)
    if (shouldOptOut && !client.optedOut) {
      void Promise.resolve(client.optOut())
        .then(() => {
          const latest = readConsent()
          if (
            args.getClient() === client &&
            latest &&
            !shouldOptOutSdkAtInit(latest) &&
            client.optedOut
          ) {
            sync()
          }
        })
        .catch((err: unknown) => {
          console.warn('[telemetry] failed to opt out PostHog SDK after policy change:', err)
        })
    } else if (!shouldOptOut && client.optedOut) {
      void Promise.resolve(client.optIn())
        .then(() => {
          const latest = readConsent()
          if (args.getClient() !== client || !latest) {
            return
          }
          if (shouldOptOutSdkAtInit(latest)) {
            if (!client.optedOut) {
              sync()
            }
            return
          }
          if (!client.optedOut && latest.effective === 'enabled') {
            args.onTelemetryEnabled()
          }
        })
        .catch((err: unknown) => {
          console.warn('[telemetry] failed to opt in PostHog SDK after policy change:', err)
        })
    }
  }
  return onTeamCapabilitiesInvalidated(sync)
}
