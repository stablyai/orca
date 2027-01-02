import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { MOBILE_PUSH_TOKEN_DIGEST_MAX_CHARS } from '#shared/notifications/mobile-push-contract'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { NOTIFICATIONS_PUSH_COVERAGE_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/mobile-runtime-capabilities'
import {
  PUSH_COVERAGE_TIMEOUT_MS,
  type ExecutionHostPushCoverage
} from '../runtime/push/push-burst-slots'
import { NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS } from '#shared/rpc-contract/notifications/notifications-params'
import { listCapableSharedControlSockets } from './desktop-presence-reporter'

const PushCoverageResponseSchema = lazyZodSchema(() => {
  const digest = z.string().min(1).max(MOBILE_PUSH_TOKEN_DIGEST_MAX_CHARS)
  return z.object({
    ok: z.literal(true),
    result: z.object({
      coveredTokenDigests: z.array(digest).max(NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS),
      receipts: z
        .array(z.object({ tokenDigest: digest, receiptId: z.string().uuid() }))
        .max(NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS)
        .optional(),
      desktopAway: z.boolean().optional()
    })
  })
})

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
      return
    }
    const startedAt = Date.now()
    const ticks = performance.now()
    const response = PushCoverageResponseSchema.safeParse(
      await target.request('notifications.pushCoverage', request, PUSH_COVERAGE_TIMEOUT_MS)
    )
    // A stalled event loop can process the reply before the overdue timeout.
    const elapsed = Math.max(Date.now() - startedAt, performance.now() - ticks)
    if (!response.success || elapsed >= PUSH_COVERAGE_TIMEOUT_MS) {
      return
    }
    return {
      digests: new Set(response.data.result.coveredTokenDigests),
      receipts: new Map(
        response.data.result.receipts?.map(({ tokenDigest, receiptId }) => [tokenDigest, receiptId])
      ),
      desktopAway: response.data.result.desktopAway
    }
  }
}
