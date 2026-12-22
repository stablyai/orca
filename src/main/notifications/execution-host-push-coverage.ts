import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { parseExecutionHostId } from '../../shared/execution-host/execution-host'
import { NOTIFICATIONS_PUSH_COVERAGE_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/mobile-runtime-capabilities'
import {
  PUSH_COVERAGE_TIMEOUT_MS,
  type ExecutionHostPushCoverage
} from '../runtime/push/push-burst-slots'
import { listCapableSharedControlSockets } from './desktop-presence-reporter'

const PushCoverageResponseSchema = lazyZodSchema(() =>
  z.object({
    ok: z.literal(true),
    result: z.object({ coveredTokenDigests: z.array(z.string()) })
  })
)

/** Older hosts, other host kinds and unreachable ones cover nothing, so this desktop pushes as before. */
function executionHostSocket(executionHost: string) {
  const host = parseExecutionHostId(executionHost)
  return host?.kind === 'runtime'
    ? listCapableSharedControlSockets(NOTIFICATIONS_PUSH_COVERAGE_RUNTIME_CAPABILITY).find(
        (candidate) => candidate.environmentId === host.environmentId
      )
    : undefined
}

export const executionHostPushCoverage: ExecutionHostPushCoverage = {
  ask: async (executionHost, request) => {
    const target = executionHostSocket(executionHost)
    if (!target) {
      return new Set()
    }
    const startedAt = Date.now()
    const ticks = performance.now()
    const response = PushCoverageResponseSchema.safeParse(
      await target.request('notifications.pushCoverage', request, PUSH_COVERAGE_TIMEOUT_MS)
    )
    // A stalled event loop can process the reply before the overdue timeout.
    const elapsed = Math.max(Date.now() - startedAt, performance.now() - ticks)
    return new Set(
      response.success && elapsed < PUSH_COVERAGE_TIMEOUT_MS
        ? response.data.result.coveredTokenDigests
        : []
    )
  }
}
