import { join } from 'node:path'
import type { BackendPortRpc } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_PUBLIC_USAGE_METHOD,
  UsageCallParams,
  type BackendBootstrap,
  type BackendDocumentBinding
} from '../../shared/backend/backend-service-contract'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_STREAM_EVENT_METHOD,
  BACKEND_RUNTIME_SUBSCRIBE_METHOD,
  BackendRuntimeCallParamsSchema,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeSubscribeParamsSchema
} from '../../shared/backend/backend-runtime-contract'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { agentTokenUsageDailySchema } from '../../shared/telemetry/schemas/telemetry-agent-token-usage-schema'
import { claudeProfileTranscriptDirs } from '../claude-usage/transcript-file-discovery'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import { managedOpenCodeAccountDataDirs } from '../opencode/accounts/opencode-managed-account-data-dirs'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../runtime/rpc/methods/eager-rpc-method-registry'
import { UsageWorktreeHistory } from '../usage/worktree-attribution/usage-worktree-history'
import { readUsageWorktreeCatalog } from '../usage/worktree-attribution/usage-worktree-metadata'
import { BackendCoreProfileShutdown } from './core-profile-shutdown'
import { activateBackendRuntime } from './core-runtime-activation'
import { prepareDesktopBackendSecrets } from './desktop-backend-secret-store'
import type { BackendServiceCleanup } from './service-composition'
import type { createUsageService } from './usage-service'

export type DesktopBackendRuntimeHost = {
  invokeControl(method: string, params: unknown, signal: AbortSignal): Promise<unknown>
  invokeDocument(
    binding: BackendDocumentBinding,
    method: string,
    params: unknown,
    signal: AbortSignal
  ): Promise<unknown>
}

export async function startDesktopBackendRuntimeHost(args: {
  config: BackendBootstrap
  control: BackendPortRpc
  abortSignal: AbortSignal
  progress: (stage: string) => void
  registerCleanup: (cleanup: BackendServiceCleanup) => void
  runQuitHandlers: () => void
}): Promise<DesktopBackendRuntimeHost> {
  const { config, control, abortSignal, progress, registerCleanup, runQuitHandlers } = args
  let activatedRuntime: OrcaRuntimeService | undefined
  let activatedStore: Store | undefined
  let closeObservability: () => Promise<void> = () => Promise.resolve()
  const profileShutdown = new BackendCoreProfileShutdown()
  registerCleanup(async () => {
    const closing = closeObservability()
    closeObservability = () => Promise.resolve()
    await closing
  })
  await activateBackendRuntime(
    {
      userDataPath: config.paths.userData,
      supervised: true,
      options: { bind: '127.0.0.1', port: 0, noPairing: true },
      prepareCliLauncher: async () => {},
      prepareSecrets: async () => {
        await prepareDesktopBackendSecrets(
          (method, params, signal) => control.call(method, params, signal),
          abortSignal
        )
      },
      runQuitHandlers,
      onProgress: progress,
      exposeRuntime(runtime, store) {
        activatedRuntime = runtime
        activatedStore = store
      }
    },
    registerCleanup,
    profileShutdown,
    (close) => {
      closeObservability = close
    }
  )
  if (!activatedRuntime || !activatedStore) {
    throw new Error('Backend runtime activation did not expose runtime and store.')
  }
  const runtime = activatedRuntime
  const store = activatedStore
  const dispatcher = new RpcDispatcher({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  const dispatchOptions = (connectionId: string, signal: AbortSignal) => ({
    signal,
    clientId: 'desktop-renderer',
    caller: DESKTOP_RPC_CALLER,
    clientKind: 'runtime' as const,
    connectionId,
    clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES
  })

  const usageWorktrees = new UsageWorktreeHistory(
    store,
    join(config.paths.userData, 'orca-usage-worktree-history.json')
  )
  let usagePromise: Promise<ReturnType<typeof createUsageService>> | null = null
  const ensureUsage = (): Promise<ReturnType<typeof createUsageService>> => {
    if (abortSignal.aborted) {
      return Promise.reject(new Error('Orca backend is stopping.'))
    }
    if (!usagePromise) {
      const pending = import('./usage-service').then(async ({ createUsageService }) => {
        const service = createUsageService({
          signal: abortSignal,
          userDataPath: config.paths.userData,
          readCatalog: () => readUsageWorktreeCatalog(usageWorktrees),
          claudeProfileDirs: async () => claudeProfileTranscriptDirs(),
          openCodeAccountDataDirs: async () => managedOpenCodeAccountDataDirs(),
          telemetry: {
            isEnabled: async () =>
              (await control.call('usage.telemetry.enabled', undefined, abortSignal)) === true,
            capture: async (totals) =>
              (await control.call(
                'usage.telemetry.captureDaily',
                agentTokenUsageDailySchema.parse(totals),
                abortSignal
              )) === true
          }
        })
        await service.ready
        return service
      })
      usagePromise = pending
      pending.catch(() => {
        if (usagePromise === pending) {
          usagePromise = null
        }
      })
    }
    return usagePromise
  }
  registerCleanup(async () => {
    await (await usagePromise?.catch(() => null))?.stop()
    usageWorktrees.dispose()
    await usageWorktrees.flush()
  })

  return {
    async invokeControl(method, params, signal) {
      if (method === BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD) {
        const { connectionId } = BackendRuntimeCleanupConnectionParamsSchema.parse(params)
        runtime.cleanupSubscriptionsForConnection(connectionId)
        return null
      }
      if (method === BACKEND_RUNTIME_CALL_METHOD) {
        const rpc = BackendRuntimeCallParamsSchema.parse(params)
        return dispatcher.dispatch(
          {
            id: 'desktop-ipc',
            authToken: 'desktop-ipc',
            orchestrationContractVersion:
              rpc.orchestration?.contractVersion ?? ORCHESTRATION_CONTRACT_VERSION,
            orchestrationRequestId: rpc.orchestration?.requestId,
            method: rpc.method,
            params: rpc.params
          },
          dispatchOptions(rpc.connectionId, signal)
        )
      }
      if (method === BACKEND_RUNTIME_SUBSCRIBE_METHOD) {
        const rpc = BackendRuntimeSubscribeParamsSchema.parse(params)
        let emittedError = false
        let lastEventDelivery: Promise<unknown> = Promise.resolve()
        await dispatcher.dispatchStreamingObjects(
          {
            id: rpc.subscriptionId,
            authToken: 'desktop-ipc',
            method: rpc.method,
            params: rpc.params
          },
          (response: RuntimeRpcResponse<unknown>) => {
            if (!response.ok) {
              emittedError = true
            }
            lastEventDelivery = control
              .call(
                BACKEND_RUNTIME_STREAM_EVENT_METHOD,
                { subscriptionId: rpc.subscriptionId, response },
                signal
              )
              .catch(() => {})
          },
          dispatchOptions(rpc.connectionId, signal)
        )
        if (emittedError) {
          await lastEventDelivery
          return null
        }
        // Hold streaming calls open until cancelled so listener-installing dispatchers detect disconnects.
        if (!signal.aborted) {
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true })
          )
        }
        return null
      }
      const usage = await ensureUsage()
      if (method === BACKEND_PUBLIC_USAGE_METHOD) {
        const call = UsageCallParams.parse(params)
        return usage.invoke(call.method, call.params, false, signal)
      }
      return usage.invoke(method, params, true, signal)
    },
    async invokeDocument(_binding, method, params, signal) {
      const usage = await ensureUsage()
      return usage.invoke(method, params, false, signal)
    }
  }
}
