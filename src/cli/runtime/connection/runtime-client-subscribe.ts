import type {
  RuntimeRpcResponse,
  RuntimeRpcSuccess
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type {
  CliStatusResult,
  RuntimeStatus
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runtimeHostConnectionState } from '../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { projectRemoteAppStatus } from '../../../shared/remote-runtime/session-graph/cli-app-status-projection'
import { readMetadata } from '../profile/metadata'
import { isProcessRunning } from './runtime-pid-liveness'
import { runtimeNotRunningError } from './runtime-restarting-error'
import type { RuntimeSourceFence } from './runtime-source-fence'
import type { RemoteRuntimeCompatGate } from './remote-runtime-compat-gate'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { recordRuntimeEnvironmentUsage } from '../../../shared/remote-runtime/host-store/runtime-environment-usage-record'
import { openLocalRuntimeStream } from './local-stream-transport'
import { assertMachineRelays } from './relayed-wsl-route'
import { loadWebSocketTransport } from '../client-lazy-loaders'
import { RuntimeClientError, RuntimeRpcFailureError } from './types'

export type RuntimeStreamCallbacks<TResult> = {
  onResponse: (response: RuntimeRpcResponse<TResult>) => void
  onError: (error: Error) => void
  onClose: () => void
}

export type RuntimeStreamSubscription = {
  unsubscribe: () => void
}

export function buildRemoteCliStatusResult(
  environmentSelector: string | null,
  response: RuntimeRpcSuccess<RuntimeStatus>
): RuntimeRpcSuccess<CliStatusResult> {
  const s = response.result
  return {
    id: response.id,
    ok: true,
    result: {
      target: { kind: 'environment', environment: environmentSelector ?? 'pairing-code' },
      app: projectRemoteAppStatus(s),
      runtime: {
        state: s.graphStatus === 'ready' ? 'ready' : 'graph_not_ready',
        reachable: true,
        connectionState: runtimeHostConnectionState({ hasStatusEntry: true, status: s }),
        runtimeId: s.runtimeId,
        ...(s.appVersion ? { appVersion: s.appVersion } : {}),
        ...(s.remoteUpdateSupport ? { remoteUpdateSupport: s.remoteUpdateSupport } : {}),
        ...(s.capabilities ? { capabilities: s.capabilities } : {}),
        ...(s.degradations ? { degradations: s.degradations } : {})
      },
      graph: { state: s.graphStatus }
    },
    _meta: response._meta
  }
}

export async function subscribeRuntimeClient<TResult>(args: {
  isRemote: boolean
  userDataPath: string
  fence: RuntimeSourceFence
  getRemote: () => Promise<[RemoteRuntimeCompatGate, PairedRuntimeConnection | null]>
  method: string
  params: unknown
  timeoutMs: number
  signal?: AbortSignal
  callbacks: RuntimeStreamCallbacks<TResult>
}): Promise<RuntimeStreamSubscription> {
  if (args.isRemote) {
    const [transport, [remoteCompat, connection]] = await Promise.all([
      loadWebSocketTransport(),
      args.getRemote()
    ])
    let target = await remoteCompat.subscriptionTarget(args.method, connection!)
    if (target.needsStatusPreflight) {
      const status = await remoteCompat.send<RuntimeStatus>({
        transport,
        connection: target.connection,
        method: 'status.get',
        params: undefined,
        timeoutMs: args.timeoutMs,
        signal: args.signal
      })
      if (status.ok === false) {
        throw new RuntimeRpcFailureError(status)
      }
      if (!target.relayed) {
        remoteCompat.noteVerifiedStatus(status.result)
      }
      // Status preflight may reconnect a direct WSL host and swap in fresh pairing credentials.
      target = await remoteCompat.subscriptionTarget(args.method, target.connection)
    }
    const relayed = target.relayed
    const machineName = relayed
      ? ((await listEnvironments(args.userDataPath).catch(() => [])).find(
          (saved) => saved.id === relayed.pairedEnvironmentId
        )?.name ?? relayed.pairedEnvironmentId)
      : ''
    const handle = await transport.subscribeWebSocket<TResult>(
      target.connection,
      args.method,
      args.params,
      args.timeoutMs,
      args.callbacks,
      relayed
        ? {
            signal: args.signal,
            envelope: { executionHost: relayed.executionHost },
            beforeSubscribe: async (sendRequest) => {
              // Verify machine relay support on the same authenticated socket before routing.
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get replies with RuntimeStatus.
              const status = (await sendRequest(
                'status.get',
                undefined,
                args.timeoutMs
              )) as RuntimeRpcResponse<RuntimeStatus>
              if (status.ok === false) {
                throw new RuntimeRpcFailureError(status)
              }
              assertMachineRelays(status, machineName)
              remoteCompat.noteVerifiedStatus(status.result)
              recordRuntimeEnvironmentUsage(args.userDataPath, relayed.pairedEnvironmentId, {
                runtimeId: status._meta.runtimeId
              })
            }
          }
        : { signal: args.signal }
    )
    return { unsubscribe: () => handle.close() }
  }
  const metadata = readMetadata(args.userDataPath)
  try {
    const source = await args.fence.check(metadata, args.method)
    return await openLocalRuntimeStream<TResult>(
      metadata,
      args.method,
      args.params,
      args.timeoutMs,
      args.callbacks,
      source,
      args.signal
    )
  } catch (error) {
    if (
      error instanceof RuntimeClientError &&
      error.code === 'runtime_unavailable' &&
      !isProcessRunning(metadata.pid)
    ) {
      throw runtimeNotRunningError()
    }
    throw error
  }
}
