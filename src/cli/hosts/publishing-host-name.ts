import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import {
  SHARING_UNAVAILABLE_ON_HOST_CODE,
  sharingUnavailableOnHostError,
  type SharingFeature
} from '../../shared/remote-runtime/host-status/sharing-unavailable-on-host'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'

async function readHostStatus(
  ctx: HandlerContext
): Promise<Pick<RuntimeStatus, 'headlessServer' | 'machineName'> | undefined> {
  try {
    return (
      await ctx.client.call<Pick<RuntimeStatus, 'headlessServer' | 'machineName'>>('status.get')
    ).result
  } catch {
    return undefined
  }
}

/** The name a headless server reports for itself; null for a desktop; undefined when status is unreadable. */
export async function readPublishingServerName(
  ctx: HandlerContext
): Promise<string | null | undefined> {
  const status = await readHostStatus(ctx)
  return status && (status.headlessServer ? status.machineName || 'this host' : null)
}

/** Not-signed-in recovery: a server is named with its Settings and CLI steps. */
export async function publishingHostSignInError(ctx: HandlerContext): Promise<RuntimeClientError> {
  const server = await readPublishingServerName(ctx)
  if (server == null) {
    return new RuntimeClientError('authentication_required', 'Sign in to Quibo and try again.')
  }
  return new RuntimeClientError('authentication_required', `${server} isn't signed in to Quibo.`, {
    nextSteps: [
      `In Quibo Settings > Quibo Account, select ${server} and sign in, or run \`orca auth login\` on ${server}.`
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
        // Only a host predating cloud services refuses this way, so it is named whatever its kind.
        (await readHostStatus(ctx))?.machineName || 'this host'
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
