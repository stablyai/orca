import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import {
  SHARING_UNAVAILABLE_ON_HOST_CODE,
  sharingUnavailableOnHostError,
  type SharingFeature
} from '../../shared/remote-runtime/host-status/sharing-unavailable-on-host'

/** Names the host that publishes, as paired Settings lists it; older hosts answer without it. */
export async function readPublishingHostName(ctx: HandlerContext): Promise<string> {
  try {
    const status = await ctx.client.call<{ machineName?: string }>('status.get')
    return status.result.machineName || 'this host'
  } catch {
    return 'this host'
  }
}

/** Not-signed-in recovery for a publishing host, whether it is this desktop or a server. */
export async function publishingHostSignInError(
  ctx: HandlerContext
): Promise<{ message: string; nextSteps: string[] }> {
  const host = await readPublishingHostName(ctx)
  return {
    message: `${host} isn't signed in to Orca.`,
    nextSteps: [
      `In Orca Settings > Orca Account, select ${host} and sign in, or run \`orca auth login\` on ${host}.`
    ]
  }
}

/** Names the host and the update step when a server too old to publish refuses. */
export function withOldHostRecovery(
  feature: SharingFeature,
  handler: CommandHandler
): CommandHandler {
  return async (ctx) => {
    try {
      await handler(ctx)
    } catch (error) {
      if (
        !(error instanceof RuntimeClientError) ||
        error.code !== SHARING_UNAVAILABLE_ON_HOST_CODE
      ) {
        throw error
      }
      const { message, nextSteps } = sharingUnavailableOnHostError(
        feature,
        await readPublishingHostName(ctx)
      )
      if (error instanceof RuntimeRpcFailureError) {
        throw new RuntimeRpcFailureError({
          ...error.response,
          error: { ...error.response.error, message, data: { nextSteps } }
        })
      }
      throw new RuntimeClientError(SHARING_UNAVAILABLE_ON_HOST_CODE, message, { nextSteps })
    }
  }
}
