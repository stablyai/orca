import type { ChildProcess } from 'node:child_process'
import {
  recordBunAotFallback,
  startBunAotHelperHealthProbe
} from '../../bun-runtime/bun-aot-runtime-health'
import type { HelperExit } from '../../bun-runtime/bun-aot-helper-session-health'
import { RuntimeClientError } from '../runtime-client-error'

export type ComputerSidecarHealth = {
  markAnswered: () => void
  /** Without `exit`, Orca stopped the sidecar itself because it failed. */
  recordExit: (exit?: HelperExit) => void
  recordFallback: (reason: string, exitCode?: number | null) => void
}

export function trackComputerSidecarStartup(
  usesBunRuntime: boolean,
  child: Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode'>
): ComputerSidecarHealth {
  const startedAt = performance.now()
  const probe = startBunAotHelperHealthProbe('sidecar', usesBunRuntime)
  return {
    markAnswered: () =>
      probe.markReady(child.pid, () => child.exitCode === null && child.signalCode === null),
    recordExit: (exit = { code: null, signal: 'SIGTERM' }) => probe.markExited(exit),
    recordFallback: (reason, exitCode) =>
      recordBunAotFallback('sidecar', reason, {
        elapsedMs: performance.now() - startedAt,
        exitCode
      })
  }
}

// Must match the refusal in native/computer-use-macos, including helpers that predate the Bun sidecar.
export function isUnauthorizedPeerError(error: unknown): boolean {
  return (
    error instanceof RuntimeClientError &&
    error.code === 'permission_denied' &&
    error.message === 'computer-use agent peer is not authorized'
  )
}
