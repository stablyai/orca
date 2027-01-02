import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { backendSpeechSpawner } from './backend-speech-worker'
import { setSpeechServiceFactoriesLoader } from '../speech/speech-runtime-service'
import { stopSpeechBeforeExit } from '../startup/quit/speech-quit-shutdown'
import type { RelayNetwork } from '../orcad/orcad-relay'
import { createSavedProxyApplication } from '../network/bounded-proxy-application'
import { API_RESPONSE_MAX_BYTES } from '#shared/network/fetch-response-body'
import {
  fetchWithElectronClientRequest,
  type ElectronRequestFactory
} from '../host/electron-client-request-fetch'
import { setBackendCloudFetch } from '../network/main-session-fetch'
import { getMainHttpClient, type MainHttpFetchInit } from '../network/http-client'
import { setRateLimitHttpClient } from '../rate-limits/rate-limit-http-client'
import { BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL } from '#shared/backend/backend-control-lane'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import {
  createRendererShutdownCheckpointService,
  type RendererShutdownCapture,
  type ShutdownCheckpointResult
} from '../core-desktop/renderer-shutdown-checkpoint-service'
import type { RegisterBackendDesktopStateIpcOptions } from './backend-desktop-state-ipc-registration'
import { syncBackendWindowSettings } from './backend-window-settings-ipc-registration'
import type { WindowWriteAttribution } from '../observability/window-write-attribution'
import type { Store } from '../persistence/loading-store/store'

/** Syncs backend GlobalSettings snapshots to main and handles main-only shutdown checkpoint invokes. */
export function installBackendDesktopSync(
  deps: Pick<RegisterBackendDesktopStateIpcOptions, 'store' | 'runtime' | 'registrar'>,
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
): () => void {
  const { store, runtime, registrar } = deps
  const unsubscribeSettings = syncBackendWindowSettings(store, notifyHost)
  const { windowOwnership } = runtime.parts.window
  const checkpoints = createRendererShutdownCheckpointService(
    store,
    (session) => runtime.parts.resume.quitResumeRecordsFor(session),
    (session, partition) => runtime.parts.resume.shutdownReconnectFactsFor(session, partition),
    {
      ownerOf: (workspace) => windowOwnership.ownerOf(workspace),
      shareOf: (windowKey, workspace) => windowOwnership.shareOf(windowKey, workspace),
      updateWindowView: (key, update) => windowOwnership.updateWindowView(key, update),
      hasSecondaryClaims: () => windowOwnership.hasSecondaryClaims(),
      runtimeRehydration: windowOwnership.runtimeRehydration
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
  lifetime: AbortSignal,
  control: BackendPortRpc
): { dispose: () => Promise<void>; relayNetwork?: RelayNetwork } {
  const proxy = createSavedProxyApplication(
    async ({ httpProxyUrl, httpProxyBypassRules }) =>
      (await callHost({ op: 'proxySettings', httpProxyUrl, httpProxyBypassRules })) === true
  )
  const whenNetworkReady = proxy.apply(store.getSettings())
  const unsubscribe = store.onSettingsChanged((updates, next) => {
    if ('httpProxyUrl' in updates || 'httpProxyBypassRules' in updates) {
      void proxy.apply(next)
    }
  })
  setSpeechServiceFactoriesLoader(async () => {
    const [
      { SttService },
      { createSttGpuPolicy },
      { spawnSttWorkerWithCpuFallback },
      { ModelManager },
      { electronSpeechDownloadRequest },
      locale
    ] = await Promise.all([
      import('../speech/stt-service'),
      import('../speech/stt-gpu-failure-marker'),
      import('../speech/stt-worker-cpu-fallback'),
      import('../speech/model-manager'),
      import('../host/electron-speech-download-request'),
      callHost({ op: 'speechLocale' })
    ])
    if (!request) {
      return (await import('../orcad/host-runtime/orcad-speech-services'))
        .orcadSpeechServiceFactories
    }
    const spawn = backendSpeechSpawner(control)
    return {
      createSttService(models, gpuEnabled) {
        const gpu = createSttGpuPolicy(models.getModelsDir(), gpuEnabled)
        return new SttService(
          models,
          () => spawnSttWorkerWithCpuFallback(spawn, gpu),
          () => spawn({ cpuOnly: false })
        )
      },
      getSystemLocale: () => String(locale),
      createModelManager: (dir) =>
        new ModelManager(
          dir,
          (url) =>
            electronSpeechDownloadRequest(request({ method: 'GET', url }), () =>
              proxy.wait(lifetime, 10000)
            ),
          undefined,
          (modelId) => {
            void callHost({
              op: 'send',
              senderId: null,
              channel: 'speech:downloadProgress',
              args: [{ modelId, progress: -1 }]
            }).catch(() => {})
          }
        )
    }
  })
  const dispose = async (): Promise<void> => {
    unsubscribe()
    await stopSpeechBeforeExit()
  }
  if (request) {
    const send = async (
      url: string,
      init?: MainHttpFetchInit,
      limits?: { maxBytes: number; proxyTimeoutMs: number }
    ): Promise<Response> => {
      const { beforeSend, ...options } = init ?? {}
      const signal = options.signal ? AbortSignal.any([options.signal, lifetime]) : lifetime
      await proxy.wait(signal, limits?.proxyTimeoutMs)
      signal.throwIfAborted()
      if (!/^https?:$/i.test(new URL(url).protocol)) {
        throw new TypeError('Only HTTP and HTTPS requests are supported')
      }
      const input = new Request(url, {
        ...options,
        signal,
        credentials: 'omit',
        cache: 'no-store'
      })
      input.headers.delete('cookie')
      beforeSend?.()
      return fetchWithElectronClientRequest(input, { request, maxBytes: limits?.maxBytes })
    }
    // Cloud callers supply their own deadlines and the grant reader enforces the archive size.
    setBackendCloudFetch(send)
    setRateLimitHttpClient({
      appliesConfiguredProxy: true,
      // An account-specific proxy still needs its own route, outside the shared session.
      fetchThroughProxy: getMainHttpClient().fetchThroughProxy,
      proxySession: () => null,
      // Leave room for the proxy error before the shortest provider deadline (10 seconds).
      fetch: (url, init) =>
        send(url, init, { maxBytes: API_RESPONSE_MAX_BYTES, proxyTimeoutMs: 9_500 })
    })
    return {
      dispose,
      relayNetwork: {
        whenNetworkReady,
        proxySession: {
          async resolveProxy(url) {
            await proxy.wait(lifetime)
            const rule = await callHost({ op: 'resolveProxy', url })
            if (typeof rule !== 'string') {
              throw new Error('Proxy resolution failed')
            }
            return rule
          }
        }
      }
    }
  }
  return { dispose }
}
