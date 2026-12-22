import type { CliStatusResult } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeRpcSuccess } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { DesktopAppRestartResult } from '../../../shared/app-lifecycle/launch/desktop-app-restart-result'
import { RuntimeClientError, RuntimeRpcFailureError } from '../connection/types'

type Status = RuntimeRpcSuccess<CliStatusResult>

export type RestartLocalOrcaDeps = {
  readStatus: () => Promise<Status>
  requestRestart: () => Promise<RuntimeRpcSuccess<DesktopAppRestartResult>>
  open: () => Promise<Status>
}

// Quit teardown flushes daemon checkpoints and agent state before the relaunch starts.
const RESTART_TIMEOUT_MS = 90_000

/** Quits the running Orca and waits for the relaunched app; opens Orca when none is running. */
export async function restartLocalOrca(
  deps: RestartLocalOrcaDeps,
  timeoutMs = RESTART_TIMEOUT_MS
): Promise<Status> {
  const before = await readInitialStatus(deps.readStatus)
  const previousPid = before?.result.runtime.reachable ? before.result.app.pid : null
  if (previousPid === null) {
    return deps.open()
  }
  const reply = await requestRestart(deps.requestRestart)
  if (!reply.restarting) {
    throw new RuntimeClientError(
      'restart_unavailable',
      reply.reason === 'serve'
        ? 'This Orca runs as `orca serve`; restart it through its service manager or `orca serve service`.'
        : 'This Orca has no desktop app to restart.'
    )
  }
  const startedAt = Date.now()
  do {
    await delay(500)
    const status = await readStatusOrNull(deps.readStatus)
    const pid = status?.result.runtime.reachable ? status.result.app.pid : null
    if (pid !== null && pid !== previousPid) {
      return deps.open()
    }
  } while (Date.now() - startedAt < timeoutMs)
  throw new RuntimeClientError(
    'runtime_restart_timeout',
    `Orca (pid ${previousPid}) did not come back within ${Math.round(timeoutMs / 1000)}s. Check whether a quit prompt is waiting in its window, then run \`orca open\`.`
  )
}

async function requestRestart(
  request: RestartLocalOrcaDeps['requestRestart']
): Promise<DesktopAppRestartResult> {
  try {
    return (await request()).result
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'restart_unsupported',
        'This Orca is too old to restart from the CLI. Quit Orca, then run `orca open`.'
      )
    }
    throw error
  }
}

// Only a runtime that is confirmed absent may be opened; a timeout may hide the running app.
async function readInitialStatus(readStatus: () => Promise<Status>): Promise<Status | null> {
  try {
    return await readStatus()
  } catch (error) {
    if (
      error instanceof RuntimeClientError &&
      !(error instanceof RuntimeRpcFailureError) &&
      error.code === 'runtime_unavailable'
    ) {
      return null
    }
    throw error
  }
}

async function readStatusOrNull(readStatus: () => Promise<Status>): Promise<Status | null> {
  try {
    return await readStatus()
  } catch (error) {
    // Between quit and relaunch the runtime is unreachable or announces its restart.
    if (
      error instanceof RuntimeClientError &&
      !(error instanceof RuntimeRpcFailureError) &&
      error.code !== 'runtime_access_denied'
    ) {
      return null
    }
    throw error
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
