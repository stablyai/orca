import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import { API_RESPONSE_MAX_BYTES } from '#shared/network/fetch-response-body'
import {
  fetchWithElectronClientRequest,
  type ElectronRequestFactory
} from '../host/electron-client-request-fetch'
import { getMainHttpClient } from '../network/http-client'
import { setRateLimitHttpClient } from '../rate-limits/rate-limit-http-client'
import { BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL } from '#shared/backend/backend-control-lane'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import {
  createRendererShutdownCheckpointService,
  type RendererShutdownCapture,
  type ShutdownCheckpointResult
} from '../core-desktop/renderer-shutdown-checkpoint-service'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { windowSettings } from '../ipc/settings/shared-settings-handlers'
import type { WindowWriteAttribution } from '../observability/window-write-attribution'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Syncs backend GlobalSettings snapshots to main and handles main-only shutdown checkpoint invokes. */
export function installBackendDesktopSync(
  deps: {
    readonly store: Store
    readonly runtime: OrcaRuntimeService
    readonly registrar: AgentHookIpcRegistrar
  },
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
): () => void {
  const { store, runtime, registrar } = deps
  const pushSettings = (): void => {
    const effective = windowSettings(store.getSettings())
    void notifyHost({ op: 'settingsSnapshot', settings: { ...effective } })
  }
  pushSettings()
  const unsubscribeSettings = store.onSettingsChanged?.(pushSettings)
  const checkpoints = createRendererShutdownCheckpointService(
    store,
    (session) => runtime.parts.resume.quitResumeRecordsFor(session),
    (session, partition) => runtime.parts.resume.shutdownReconnectFactsFor(session, partition),
    {
      ownerOf: (workspace) => runtime.windowOwnership.ownerOf(workspace),
      shareOf: (windowKey, workspace) => runtime.windowOwnership.shareOf(windowKey, workspace),
      updateWindowView: (key, update) => runtime.windowOwnership.updateWindowView(key, update),
      hasSecondaryClaims: () => runtime.windowOwnership.hasSecondaryClaims(),
      runtimeRehydration: runtime.windowOwnership.runtimeRehydration
    }
  )
  registrar.handle(
    BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
    async (
      _event,
      capture: RendererShutdownCapture,
      senderWindowKey?: string,
      writer?: WindowWriteAttribution
    ): Promise<ShutdownCheckpointResult> => {
      const res = checkpoints.stage(capture, senderWindowKey, writer)
      return res.staged.ok ? res.durable : { ok: false }
    }
  )
  return () => {
    unsubscribeSettings?.()
    registrar.removeHandler?.(BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL)
  }
}

/** Publish the saved policy before services start and wait for the latest edit before dispatch. */
export function installBackendHttpClient(
  store: Store,
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>,
  request: ElectronRequestFactory | undefined,
  lifetime: AbortSignal
): () => void {
  const apply = ({ httpProxyUrl, httpProxyBypassRules }: NetworkProxySettings) =>
    callHost({ op: 'proxySettings', httpProxyUrl, httpProxyBypassRules }).then(
      (result) => result === true,
      () => false
    )
  let applied = apply(store.getSettings())
  const unsubscribe = store.onSettingsChanged((updates, next) => {
    if ('httpProxyUrl' in updates || 'httpProxyBypassRules' in updates) {
      applied = apply(next)
    }
  })
  if (request) {
    setRateLimitHttpClient({
      appliesConfiguredProxy: true,
      // An account-specific proxy still needs its own route, outside the shared session.
      fetchThroughProxy: getMainHttpClient().fetchThroughProxy,
      proxySession: () => null,
      async fetch(url, init) {
        const { beforeSend, ...options } = init ?? {}
        const signal = options.signal ? AbortSignal.any([options.signal, lifetime]) : lifetime
        let retried = false
        let observed: Promise<boolean>
        let ready: boolean
        do {
          observed = applied
          ready = await waitForPromiseWithSignal(observed, signal)
          if (!ready && applied === observed && !retried) {
            retried = true
            applied = apply(store.getSettings())
          }
        } while (observed !== applied)
        signal.throwIfAborted()
        if (!ready) {
          throw new Error(
            'Orca could not apply the saved network proxy. Try again after it reconnects.'
          )
        }
        if (!/^https?:$/i.test(new URL(url).protocol)) {
          throw new TypeError('Only HTTP and HTTPS requests are supported')
        }
        const streamUpload = options.body instanceof ReadableStream
        const input = new Request(url, {
          ...options,
          signal,
          credentials: 'omit',
          cache: 'no-store',
          ...(streamUpload ? { duplex: 'half' } : {})
        })
        input.headers.delete('cookie')
        beforeSend?.()
        return fetchWithElectronClientRequest(input, {
          request,
          maxBytes: API_RESPONSE_MAX_BYTES,
          streamUpload
        })
      }
    })
  }
  return () => {
    unsubscribe()
    setRateLimitHttpClient(undefined)
  }
}
