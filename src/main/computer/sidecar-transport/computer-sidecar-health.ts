import {
  recordBunAotFallback,
  startBunAotHelperHealthProbe
} from '../../runtime/bun-aot-runtime-health'
import { RuntimeClientError } from '../runtime-client-error'

export type ComputerSidecarHealth = {
  markAnswered: () => void
  recordFallback: (reason: string, exitCode?: number | null) => void
}

export function trackComputerSidecarStartup(
  usesBunRuntime: boolean,
  pid: number | undefined
): ComputerSidecarHealth {
  const startedAt = performance.now()
  const probe = startBunAotHelperHealthProbe('sidecar', usesBunRuntime)
  return {
    markAnswered: () => probe.markReady(pid),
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
