import type { AcpTurnEnding } from './acp-dialect'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'

export type AcpUsageLimitReset = (
  connection: Pick<AcpStructuredConnection, 'requestExtension'>,
  detail: string,
  at: number
) => Promise<AcpTurnEnding['usageLimit']> | undefined

/** A usage-limit ending naming only the window and reset the provider's words gave. */
export function providerUsageLimitEnding(
  weekly: boolean,
  resetsAt: number | undefined
): Pick<AcpTurnEnding, 'stopReason' | 'usageLimit'> {
  return {
    stopReason: 'rate_limit',
    ...(weekly || resetsAt !== undefined
      ? {
          usageLimit: {
            ...(weekly ? { window: 'weekly' as const } : {}),
            ...(resetsAt === undefined ? {} : { resetsAt })
          }
        }
      : {})
  }
}
