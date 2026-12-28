import type {
  CliStatusResult,
  RuntimeStatus
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runtimeHostConnectionState } from '../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import {
  findTransport,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { tryReadMetadata } from '../profile/metadata'
import { readActiveRuntimeRestart } from '../connection/runtime-restart-wait'
import { runtimeRestartingData } from '../connection/runtime-restarting-error'
import { sendRequest } from '../connection/transport'
import {
  projectRemoteAppStatus,
  resolveDesktopWindowStatus
} from '../../../shared/remote-runtime/session-graph/cli-app-status-projection'
import { RuntimeClientError, RuntimeRpcFailureError } from '../connection/types'
import type {
  RuntimeRpcResponse,
  RuntimeRpcSuccess
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { isProcessRunning } from '../connection/runtime-pid-liveness'
import { runtimeAccessDeniedError } from '../connection/runtime-access-denied'

/** A busy app can take seconds to answer. */
const STATUS_TIMEOUT_MS = 10_000

export async function getCliStatus(
  userDataPath: string,
  timeoutMs = STATUS_TIMEOUT_MS
): Promise<RuntimeRpcSuccess<CliStatusResult>> {
  const metadata = tryReadMetadata(userDataPath, { throwOnAccessDenied: true })
  const transport = metadata ? findTransport(metadata, 'unix', 'named-pipe') : null
  if (!transport || !metadata?.authToken) {
    return await offlineStatus(userDataPath, metadata ? 'stale_bootstrap' : 'not_running')
  }
  let response: RuntimeRpcResponse<RuntimeStatus>
  try {
    response = await sendRequest<RuntimeStatus>(metadata, 'status.get', undefined, timeoutMs)
  } catch (error) {
    // A relaunch can leave its metadata behind, as can an app that exited and never came back.
    if (
      error instanceof RuntimeClientError &&
      error.code === 'runtime_unavailable' &&
      ((await readActiveRuntimeRestart(userDataPath)) || !isProcessRunning(metadata.pid))
    ) {
      return await offlineStatus(userDataPath, 'stale_bootstrap')
    }
    throw error
  }
  return projectConnectedStatus(metadata, response)
}

async function offlineStatus(
  userDataPath: string,
  state: 'stale_bootstrap' | 'not_running'
): Promise<RuntimeRpcSuccess<CliStatusResult>> {
  const restart = await readActiveRuntimeRestart(userDataPath)
  return buildCliStatusResponse({
    app: {
      running: false,
      pid: null,
      ...(restart ? { restarting: runtimeRestartingData(restart, Date.now()) } : {})
    },
    runtime: {
      // Existing metadata proves the runtime started at least once.
      state,
      reachable: false,
      runtimeId: null
    },
    graph: {
      state: 'not_running'
    }
  })
}

export type OfflineRuntimeAdmission = {
  reachable: boolean
  legacyPidRunning: boolean
  pid: number | null
}

// Shipped offline commands retain their original admission policy, separate from connection truth.
export async function getOfflineRuntimeAdmission(
  userDataPath: string
): Promise<OfflineRuntimeAdmission> {
  const metadata = tryReadMetadata(userDataPath)
  const transport = metadata ? findTransport(metadata, 'unix', 'named-pipe') : null
  if (!transport || !metadata?.authToken) {
    return { reachable: false, legacyPidRunning: false, pid: null }
  }
  try {
    const response = await sendRequest<RuntimeStatus>(
      metadata,
      'status.get',
      undefined,
      1000,
      undefined,
      undefined,
      {
        classifySocketError: (error) => {
          const code = 'code' in error ? error.code : undefined
          return (code === 'EPERM' || code === 'EACCES') && isProcessRunning(metadata.pid)
            ? runtimeAccessDeniedError(error)
            : null
        }
      }
    )
    const status = projectConnectedStatus(metadata, response)
    return {
      reachable: status.result.runtime.reachable,
      legacyPidRunning: status.result.app.running,
      pid: status.result.app.pid ?? null
    }
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'runtime_access_denied') {
      throw error
    }
    const running = isProcessRunning(metadata.pid)
    return { reachable: false, legacyPidRunning: running, pid: running ? metadata.pid : null }
  }
}

function projectConnectedStatus(
  metadata: RuntimeMetadata,
  response: RuntimeRpcResponse<RuntimeStatus>
): RuntimeRpcSuccess<CliStatusResult> {
  if (response.ok === false) {
    throw new RuntimeRpcFailureError(response)
  }
  const graphState = response.result.graphStatus
  const desktopWindowStatus = resolveDesktopWindowStatus(response.result)
  return buildCliStatusResponse({
    app: {
      running: true,
      pid: metadata.pid,
      ...(desktopWindowStatus ? { desktopWindowStatus } : {})
    },
    runtime: {
      state: graphState === 'ready' ? 'ready' : 'graph_not_ready',
      reachable: true,
      connectionState: runtimeHostConnectionState({
        hasStatusEntry: true,
        status: response.result
      }),
      runtimeId: response.result.runtimeId,
      ...(response.result.appVersion ? { appVersion: response.result.appVersion } : {}),
      ...(response.result.remoteUpdateSupport
        ? { remoteUpdateSupport: response.result.remoteUpdateSupport }
        : {}),
      ...(response.result.capabilities ? { capabilities: response.result.capabilities } : {}),
      ...(response.result.degradations ? { degradations: response.result.degradations } : {})
    },
    graph: {
      state: graphState
    }
  })
}

function buildCliStatusResponse(result: CliStatusResult): RuntimeRpcSuccess<CliStatusResult> {
  return {
    id: 'local-status',
    ok: true,
    result: { target: { kind: 'local' }, ...result },
    _meta: {
      runtimeId: result.runtime.runtimeId ?? 'none'
    }
  }
}

/** Projects an authenticated host reply into CLI status without treating unknown state as ready. */
export function projectRemoteCliStatus(
  response: RuntimeRpcSuccess<RuntimeStatus>,
  environmentSelector: string | null
): RuntimeRpcSuccess<CliStatusResult> {
  const graphState = response.result.graphStatus
  return {
    id: response.id,
    ok: true,
    result: {
      target: {
        kind: 'environment',
        environment: environmentSelector ?? 'pairing-code'
      },
      app: projectRemoteAppStatus(response.result),
      runtime: {
        state: graphState === 'ready' ? 'ready' : 'graph_not_ready',
        reachable: true,
        connectionState: runtimeHostConnectionState({
          hasStatusEntry: true,
          status: response.result
        }),
        runtimeId: response.result.runtimeId,
        ...(response.result.appVersion ? { appVersion: response.result.appVersion } : {}),
        ...(response.result.remoteUpdateSupport
          ? { remoteUpdateSupport: response.result.remoteUpdateSupport }
          : {}),
        ...(response.result.capabilities ? { capabilities: response.result.capabilities } : {}),
        ...(response.result.degradations ? { degradations: response.result.degradations } : {})
      },
      graph: {
        state: graphState
      }
    },
    _meta: response._meta
  }
}
