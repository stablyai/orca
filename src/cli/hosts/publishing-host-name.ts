import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import {
  SHARING_UNAVAILABLE_ON_HOST_CODE,
  sharingUnavailableOnHostError,
  type SharingFeature
} from '../../shared/remote-runtime/host-status/sharing-unavailable-on-host'
import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeStatus
} from '../../shared/remote-runtime/session-graph/runtime-session-contracts'

/** Names the publishing host when it is a headless server; null for a desktop, whose agents keep the device wording. */
export async function readPublishingServerName(ctx: HandlerContext): Promise<string | null> {
  try {
    const { result } =
      await ctx.client.call<Pick<RuntimeStatus, 'authoritativeWindowId' | 'machineName'>>(
        'status.get'
      )
    if (result.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      return null
    }
    return result.machineName || 'this host'
  } catch {
    return null
  }
}

/** Not-signed-in recovery: a server is named with its Settings and CLI steps. */
export async function publishingHostSignInError(ctx: HandlerContext): Promise<RuntimeClientError> {
  const server = await readPublishingServerName(ctx)
  if (server === null) {
    return new RuntimeClientError('authentication_required', 'Sign in to Orca and try again.')
  }
  return new RuntimeClientError('authentication_required', `${server} isn't signed in to Orca.`, {
    nextSteps: [
      `In Orca Settings > Orca Account, select ${server} and sign in, or run \`orca auth login\` on ${server}.`
    ]
  })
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
        (await readPublishingServerName(ctx)) ?? 'this host'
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
