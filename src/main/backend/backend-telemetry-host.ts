import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import type { BackendBootstrap } from '#shared/backend/backend-service-contract'
import { DESKTOP_TELEMETRY_HAS_BROWSER_EXTENSIONS_METHOD } from '#shared/backend/backend-telemetry-ipc-channels'
import { DESKTOP_TELEMETRY_HTTP_FETCH_METHOD } from '#shared/backend/desktop-http-contract'
import type { EventName, EventProps } from '#shared/telemetry/telemetry-event-classification'
import type { Store } from '../persistence/loading-store/store'
import { setOrchestrationPreRetirementHook } from '../runtime/orchestration/db/maintenance/orchestration-db-maintenance'
import {
  isDesktopProfileTelemetryOwner,
  setDesktopProfileTelemetryOwner
} from '../startup/profile-startup/desktop-profile-instance-lock'
import { captureAgentTokenUsageDaily } from '../telemetry/agent-token-usage-capture'
import {
  initTelemetry,
  startOwnedSidebarChoices,
  isTelemetryEnabled,
  shutdownTelemetry,
  track,
  trackAppOpenedOnce
} from '../telemetry/client'
import { resolveConsent } from '../telemetry/consent'
import {
  createAutomationRunsDailyOutcomeReporter,
  createOrchestrationDailyOutcomeReporter
} from '../telemetry/daily-outcome-reporters'
import { setTelemetryFetchTransport } from '../telemetry/posthog-transport'
import {
  installTelemetryReporters,
  type ProfileStateAuthorityTelemetry
} from '../startup/telemetry-reporters'
import type { UsageTelemetryHost } from '../usage/usage-store-host'
import { createDesktopHttpRelayFetch } from './desktop-http-relay-client'
import type { BackendServiceCleanup } from './service-composition'

const TELEMETRY_CLIENT_START_FALLBACK_MS = 15_000

export type BackendTelemetryHost = {
  onMainWindowLoaded(): void
  onMainTrack(name: unknown, props: unknown): boolean
  onProfileOwnerChanged(owned: unknown): void
  hasInstalledBrowserExtensions(): Promise<boolean> | boolean
  readonly usageTelemetry: UsageTelemetryHost
  readonly onAutomationTelemetryTick: () => Promise<void>
}

/** Starts desktop usage data inside the runtime backend; never called by standalone orcad servers. */
export function installBackendTelemetry(args: {
  config: Pick<BackendBootstrap, 'desktopLaunchId' | 'backendRestarted' | 'paths'>
  store: Store
  control: Pick<BackendPortRpc, 'call'>
  registerCleanup: (cleanup: BackendServiceCleanup) => void
  profileStateAuthority?: ProfileStateAuthorityTelemetry
  hasInstalledBrowserExtensions?: () => Promise<boolean> | boolean
}): BackendTelemetryHost {
  const { config, store, control, registerCleanup } = args
  // Own abort lifetime so shutdownTelemetry() can still flush via main's relay during clean stop.
  const relayAbort = new AbortController()
  let pendingStart: (() => void) | null = null
  let startFallback: ReturnType<typeof setTimeout> | null = null
  let mainWindowLoaded = false
  let wslUsageReporter: { stop(): void } | null = null
  let wslUsageStarted = false
  let profileOwnerGranted = false
  let profileOwnerRevoked = false
  let stopped = false

  const canReport = (): boolean =>
    !stopped && isDesktopProfileTelemetryOwner() && isTelemetryEnabled()
  const triggerStart = (): void => {
    if (startFallback) {
      clearTimeout(startFallback)
      startFallback = null
    }
    const start = pendingStart
    pendingStart = null
    start?.()
    if (
      !stopped &&
      isDesktopProfileTelemetryOwner() &&
      !wslUsageStarted &&
      process.platform === 'win32'
    ) {
      wslUsageStarted = true
      const userDataPath = config.paths.userData
      void import('../telemetry/wsl-usage-reporter')
        .then(({ WslUsageReporter }) => {
          if (stopped || !isDesktopProfileTelemetryOwner()) {
            return
          }
          const reporter = new WslUsageReporter(store, userDataPath, {
            telemetryEnabled: canReport
          })
          wslUsageReporter = reporter
          reporter.start()
        })
        .catch((error) => console.warn('[telemetry] Failed to start WSL usage reporter:', error))
    }
  }

  // Never assume ownership on startup; main grants it after readiness if it still holds the lock.
  setDesktopProfileTelemetryOwner(null)
  const relayFetch = createDesktopHttpRelayFetch(
    (method, params, signal) => control.call(method, params, signal),
    DESKTOP_TELEMETRY_HTTP_FETCH_METHOD,
    relayAbort.signal
  )
  setTelemetryFetchTransport({
    fetch: (url, init) => relayFetch(url, { ...init, redirect: 'error' }),
    disableCompression: true
  })
  initTelemetry(
    store,
    (start) => {
      if (mainWindowLoaded) {
        setImmediate(start)
        return
      }
      pendingStart = start
      startFallback = setTimeout(triggerStart, TELEMETRY_CLIENT_START_FALLBACK_MS)
      startFallback.unref?.()
    },
    {
      sessionId: config.desktopLaunchId,
      launchId: config.desktopLaunchId,
      desktopCoreOwner: config.backendRestarted ? 'backend_restarted' : 'backend'
    }
  )
  const disposeReporters = installTelemetryReporters(store, {
    profileStateStartup: args.profileStateAuthority
  })
  setOrchestrationPreRetirementHook(createOrchestrationDailyOutcomeReporter(store))
  const onAutomationTelemetryTick = createAutomationRunsDailyOutcomeReporter(store)
  const usageTelemetry: UsageTelemetryHost = {
    isEnabled: async () => canReport(),
    capture: async (totals) => canReport() && captureAgentTokenUsageDaily(totals)
  }

  registerCleanup(async () => {
    stopped = true
    if (startFallback) {
      clearTimeout(startFallback)
      startFallback = null
    }
    pendingStart = null
    wslUsageReporter?.stop()
    wslUsageReporter = null
    try {
      await shutdownTelemetry()
    } finally {
      disposeReporters()
      setOrchestrationPreRetirementHook(undefined)
      setDesktopProfileTelemetryOwner(null)
      relayAbort.abort(new Error('Backend telemetry stopped.'))
      setTelemetryFetchTransport(null)
    }
  })

  const onMainWindowLoaded = (): void => {
    mainWindowLoaded = true
    triggerStart()
    if (resolveConsent(store.getSettings()).effective === 'enabled') {
      trackAppOpenedOnce()
    }
  }

  const onMainTrack = (name: unknown, props: unknown): boolean => {
    if (typeof name !== 'string') {
      return false
    }
    if (
      props !== null &&
      props !== undefined &&
      (typeof props !== 'object' || Array.isArray(props))
    ) {
      return false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: track validates event name and props against the strict event schema before capture.
    return track(name as EventName, (props ?? {}) as EventProps<EventName>)
  }

  const onProfileOwnerChanged = (owned: unknown): void => {
    if (typeof owned !== 'boolean' || stopped) {
      return
    }
    if (owned) {
      if (profileOwnerGranted || profileOwnerRevoked) {
        return
      }
      profileOwnerGranted = true
      setDesktopProfileTelemetryOwner(config.paths.userData)
      startOwnedSidebarChoices()
      if (mainWindowLoaded || !pendingStart) {
        triggerStart()
      }
      void Promise.resolve()
        .then(() => onAutomationTelemetryTick())
        .catch(() => {})
    } else {
      profileOwnerRevoked = true
      wslUsageReporter?.stop()
      setDesktopProfileTelemetryOwner(null)
    }
  }

  const hasInstalledBrowserExtensions =
    args.hasInstalledBrowserExtensions ??
    (async () =>
      Boolean(
        await control.call(DESKTOP_TELEMETRY_HAS_BROWSER_EXTENSIONS_METHOD, null, relayAbort.signal)
      ))

  return {
    onMainWindowLoaded,
    onMainTrack,
    onProfileOwnerChanged,
    hasInstalledBrowserExtensions,
    usageTelemetry,
    onAutomationTelemetryTick
  }
}
