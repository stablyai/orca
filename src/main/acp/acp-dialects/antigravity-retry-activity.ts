import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { mapProviderRetryTurnActivity } from '../../native-chat/agent-session-wire/providers/provider-retry-activity'
import type { AcpDialectNotification } from './acp-dialect'

export const ANTIGRAVITY_RETRY_ACTIVITY_METHOD = 'orca/antigravityRetryActivity'

const retryActivityParamsSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    retry: z
      .object({
        attempt: z.number().int().positive(),
        delayMs: z.number().positive(),
        status: z.number().int().positive().optional(),
        error: z.string().optional(),
        rawMessage: z.string().optional()
      })
      .nullable()
  })
)

/** Map an out-of-band Antigravity retry observation into live turn retry activity. */
export function antigravityRetryActivityNotification(
  method: string,
  params: unknown,
  at: number
): AcpDialectNotification | undefined {
  if (method !== ANTIGRAVITY_RETRY_ACTIVITY_METHOD) {
    return undefined
  }
  const parsed = retryActivityParamsSchema.safeParse(params)
  if (!parsed.success) {
    return { disposition: 'ignore' }
  }
  const { retry } = parsed.data
  if (retry === null) {
    return { disposition: 'map', activity: null }
  }
  return {
    disposition: 'map',
    activity: mapProviderRetryTurnActivity({
      status: retry.status,
      error: retry.error,
      attempt: retry.attempt,
      delayMs: retry.delayMs,
      observedAt: at,
      rawMessage: retry.rawMessage
    })
  }
}
