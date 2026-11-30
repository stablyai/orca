import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcRequest } from '../core'

const REQUIRED_PREFIXES = [
  'orchestration.',
  'bots.',
  'connector.',
  'connectors.',
  'pairedServerAsks.'
] as const

const OPTIONAL_PREFIXES = ['workspaceCleanup.'] as const

const OPTIONAL_METHODS = new Set(['folderWorkspace.delete', 'worktree.ps', 'worktree.rm'])

function waitWithSignals(
  promise: Promise<void>,
  signals: readonly (AbortSignal | undefined)[]
): Promise<void> {
  const active = signals.filter((signal): signal is AbortSignal => signal !== undefined)
  if (active.length === 0) {
    return promise
  }
  if (active.some((signal) => signal.aborted)) {
    return Promise.reject(new Error('runtime_unavailable'))
  }
  return new Promise<void>((resolve, reject) => {
    let done = false
    const onAbort = (): void => {
      if (done) {
        return
      }
      done = true
      cleanup()
      reject(new Error('runtime_unavailable'))
    }
    const cleanup = (): void => {
      for (const signal of active) {
        signal.removeEventListener('abort', onAbort)
      }
    }
    for (const signal of active) {
      signal.addEventListener('abort', onAbort, { once: true })
    }
    void promise.then(
      () => {
        if (!done) {
          done = true
          cleanup()
          resolve()
        }
      },
      (error: unknown) => {
        if (!done) {
          done = true
          cleanup()
          reject(error)
        }
      }
    )
  })
}

/** Waits for an in-flight orchestration.db startup open before admitting RPCs that may read it. */
export function orchestrationStartupWaitFor(
  runtime: Partial<
    Pick<OrcaRuntimeService, 'isOrchestrationDbStartupPending' | 'orchestrationDbStartupOpened'>
  >,
  request: RpcRequest,
  signals: readonly (AbortSignal | undefined)[] = []
): Promise<void> | null {
  if (!runtime.isOrchestrationDbStartupPending?.() || !runtime.orchestrationDbStartupOpened) {
    return null
  }
  const methodName = request.method
  if (
    request.orchestrationPeerRun !== undefined ||
    REQUIRED_PREFIXES.some((prefix) => methodName.startsWith(prefix))
  ) {
    return waitWithSignals(runtime.orchestrationDbStartupOpened(), signals)
  }
  const mayReadExistingDb =
    OPTIONAL_METHODS.has(methodName) ||
    OPTIONAL_PREFIXES.some((prefix) => methodName.startsWith(prefix))
  return mayReadExistingDb
    ? waitWithSignals(
        runtime.orchestrationDbStartupOpened().catch(() => {}),
        signals
      )
    : null
}
