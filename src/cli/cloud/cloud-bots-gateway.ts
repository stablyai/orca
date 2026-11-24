// Private build only: the CLI's caller for the cloud-bots gateway (/v1/team/cloud-bots/*, DESIGN 5.2),
// with the `orca cloud login` credentials, and gateway failures in the CLI's words.
import { randomUUID } from 'node:crypto'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  createCloudBotsGatewayClient,
  type CloudBotsGatewayClient,
  type CloudBotsGatewayFailure,
  type CloudBotsGatewayOp,
  type CloudBotsGatewayParams,
  type CloudBotsGatewayValue
} from '../../shared/cloud-bots-gateway/cloud-bots-gateway-client'
import { resolveCloudCredentials } from './cloud-credentials'
import type { CloudHandlerDeps } from './cloud-operations'

const LOGIN_STEP =
  'Create an Orca API key with Cloud bots access in the Orca Cloud console (Orca → Settings → API keys & connected apps), then run `orca cloud login`.'
export type Gateway = {
  call<K extends CloudBotsGatewayOp>(
    op: K,
    params: CloudBotsGatewayParams<K>,
    options?: { requestId?: string }
  ): Promise<CloudBotsGatewayValue<K>>
}

/** A gateway failure in the CLI's words. Codes and the server's message stay in `error.data`. */
export function cloudBotsError(
  op: CloudBotsGatewayOp,
  received: CloudBotsGatewayFailure,
  requestId?: string
): RuntimeClientError {
  // A run link someone may not inspect reads exactly like an unknown one, byte for byte, in text and
  // --json: no server code, status or message survives, since "no access" would tell them the link
  // is their team's.
  const failure: CloudBotsGatewayFailure =
    op === 'resolveRunLink' &&
    (received.code === 'capability_required' || received.code === 'not_found')
      ? { code: 'not_found', status: 404 }
      : received
  const data = (nextSteps: string[], extra: Record<string, unknown> = {}) => ({
    code: failure.code,
    status: failure.status,
    ...(failure.message ? { serverMessage: failure.message } : {}),
    ...extra,
    nextSteps
  })
  switch (failure.code) {
    case 'invalid_params':
      return new RuntimeClientError(
        'invalid_argument',
        "That isn't a valid bot, run or message.",
        data([])
      )
    case 'unauthenticated':
      return new RuntimeClientError(
        'cloud_unauthorized',
        'Orca Cloud did not accept these credentials.',
        data([LOGIN_STEP])
      )
    case 'team_required':
      return new RuntimeClientError(
        'cloud_forbidden',
        'Cloud bots belong to a team. These credentials are for a personal account.',
        data([LOGIN_STEP])
      )
    case 'not_found':
      return op === 'listBots'
        ? new RuntimeClientError(
            'cloud_bots_unavailable',
            "Cloud bots aren't available for this team yet.",
            data([])
          )
        : new RuntimeClientError(
            'cloud_not_found',
            "No bot or run with that ID, or you don't have access to it.",
            data(['Run `orca cloud bots list` or `orca cloud bots runs` to see what you can use.'])
          )
    case 'forbidden':
      if (failure.scope) {
        return new RuntimeClientError(
          'cloud_forbidden',
          `This Orca API key is missing the ${failure.scope} scope.`,
          data([LOGIN_STEP], { scope: failure.scope })
        )
      }
      if (failure.desktopOnly) {
        return new RuntimeClientError(
          'cloud_bots_desktop_only',
          'Do this in the Orca app.',
          data([])
        )
      }
      return new RuntimeClientError(
        'cloud_forbidden',
        "You don't have access to do this for this bot.",
        data([])
      )
    case 'capability_required':
    case 'not_member':
      return new RuntimeClientError(
        'cloud_forbidden',
        "You don't have access to do this for this bot.",
        data(['Ask a team admin for access in the Orca app.'])
      )
    case 'bot_not_enabled':
      return new RuntimeClientError(
        'cloud_bots_not_enabled',
        "This bot isn't on. A team admin can turn it on in the Orca app.",
        data([])
      )
    case 'admission_closed':
    case 'capacity':
      return new RuntimeClientError(
        'cloud_bots_busy',
        "Cloud bots aren't taking new work right now. Nothing was sent.",
        data(['Try again in a few minutes.'])
      )
    case 'run_finished':
    case 'run_stopped':
      return new RuntimeClientError('cloud_conflict', 'This run has already ended.', data([]))
    case 'rate_limited':
      return new RuntimeClientError(
        'cloud_rate_limited',
        'Too many requests to Orca Cloud right now.',
        data(['Try again in a moment.'])
      )
    case 'unreachable':
    case 'timeout':
      return new RuntimeClientError(
        'cloud_unreachable',
        "Couldn't reach Orca Cloud.",
        data(
          requestId
            ? [
                `It may have gone through: rerun with --idempotency-key ${requestId} so a retry can't send it twice.`
              ]
            : ['Check your network and ORCA_CLOUD_API_URL, then try again.'],
          requestId ? { idempotencyKey: requestId } : {}
        )
      )
    default:
      return new RuntimeClientError(
        `cloud_bots_${failure.code.replace(/[^a-z0-9_]/g, '_')}`,
        failure.message ?? "Orca Cloud couldn't do that.",
        data([])
      )
  }
}

export function gatewayFor(deps: CloudHandlerDeps): Gateway {
  const credentials = resolveCloudCredentials(deps.env, { fs: deps.fs, home: deps.home })
  const client: CloudBotsGatewayClient = createCloudBotsGatewayClient({
    baseUrl: credentials.apiUrl,
    token: () => credentials.token,
    newRequestId: () => randomUUID(),
    fetch: (input, init) => deps.fetch(String(input), init ?? {})
  })
  return {
    async call(op, params, options = {}) {
      const result = await client.call(op, params, options)
      if (!result.ok) {
        throw cloudBotsError(op, result.error, options.requestId)
      }
      return result.value
    }
  }
}
