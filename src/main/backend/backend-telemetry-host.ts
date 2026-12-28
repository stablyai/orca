import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import type { BackendBootstrap } from '#shared/backend/backend-service-contract'
import {
  BACKEND_TELEMETRY_IPC_INVOKE_CHANNELS,
  BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL
} from '#shared/backend/backend-telemetry-ipc-channels'
import { DESKTOP_TELEMETRY_HTTP_FETCH_METHOD } from '#shared/backend/desktop-http-contract'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { registerTelemetryHandlers } from '../ipc/telemetry'
import type { Store } from '../persistence/loading-store/store'
import { initTelemetry, shutdownTelemetry, trackAppOpenedOnce } from '../telemetry/client'
import { initCohortClassifier } from '../telemetry/cohort-classifier'
import { resolveConsent } from '../telemetry/consent'
import { initOnboardingCohortClassifier } from '../telemetry/onboarding-cohort-classifier'
import { setTelemetryFetchTransport } from '../telemetry/posthog-transport'
import { createDesktopHttpRelayFetch } from './desktop-http-relay-client'
import type { BackendServiceCleanup } from './service-composition'

const TELEMETRY_CLIENT_START_FALLBACK_MS = 15_000

export type BackendTelemetryHost = {
  registerIpcHandlers(registrar: AgentHookIpcRegistrar): () => void
}

/** Starts desktop usage data inside the runtime backend; never called by standalone orcad servers. */
export function installBackendTelemetry(args: {
  config: Pick<BackendBootstrap, 'desktopLaunchId' | 'backendRestarted'>
  store: Store
  control: Pick<BackendPortRpc, 'call'>
  registerCleanup: (cleanup: BackendServiceCleanup) => void
}): BackendTelemetryHost {
  const { config, store, control, registerCleanup } = args
  // Own abort lifetime so shutdownTelemetry() can still flush via main's relay during clean stop.
  const relayAbort = new AbortController()
  let pendingStart: (() => void) | null = null
  let startFallback: ReturnType<typeof setTimeout> | null = null
  let mainWindowLoaded = false

  const triggerStart = (): void => {
    if (startFallback) {
      clearTimeout(startFallback)
      startFallback = null
    }
    const start = pendingStart
    pendingStart = null
    start?.()
  }

  initCohortClassifier(store)
  initOnboardingCohortClassifier(store)
  setTelemetryFetchTransport({
    fetch: createDesktopHttpRelayFetch(
      (method, params, signal) => control.call(method, params, signal),
      DESKTOP_TELEMETRY_HTTP_FETCH_METHOD,
      relayAbort.signal
    ),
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

  registerCleanup(async () => {
    if (startFallback) {
      clearTimeout(startFallback)
      startFallback = null
    }
    pendingStart = null
    try {
      await shutdownTelemetry()
    } finally {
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

  return {
    registerIpcHandlers(registrar) {
      registerTelemetryHandlers(store, { registrar })
      registrar.on(BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL, onMainWindowLoaded)
      return () => {
        for (const channel of BACKEND_TELEMETRY_IPC_INVOKE_CHANNELS) {
          registrar.removeHandler?.(channel)
        }
        registrar.removeListener?.(
          BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
          onMainWindowLoaded
        )
      }
    }
  }
}
