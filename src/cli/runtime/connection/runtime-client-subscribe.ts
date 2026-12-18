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
import { openLocalRuntimeStream } from './local-stream-transport'
import { loadWebSocketTransport } from '../client-lazy-loaders'
import { RuntimeClientError } from './types'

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
    return await remoteCompat.subscribe<TResult>({
      transport,
      connection: connection!,
      method: args.method,
      params: args.params,
      timeoutMs: args.timeoutMs,
      signal: args.signal,
      callbacks: args.callbacks
    })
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
