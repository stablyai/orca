/**
 * One request a program sends through the gateway under a live grant. The grant stands for the
 * approval given when it was made, so nobody is asked again; the key as it is now still decides the
 * rest: its hosts, its slot, its methods, whether env use is still on, whether its rule still lets
 * this caller in, and its daily limit. The request then takes the same path as `orca http --key`
 * (`sendWithApiKey`).
 *
 * Each request counts as one use of the key. Past the daily limit it is refused with
 * `daily_limit_reached` (429), never asked about: a running program would raise a confirm per call.
 */
import type { ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import type { ApiKeyHttpResult } from '../../shared/api-keys/api-key-call-types'
import { decideBrowserPasswordAgentAccess } from '../browser-passwords/browser-password-agent-access-rule'
import { sendWithApiKey, type ApiKeyAgentDeps } from './api-key-agent'
import type { ApiKeyApproval } from './api-key-approval'
import {
  apiKeyGatewayHeaderLines,
  apiKeyGatewayUpstreamUrl,
  type ApiKeyGatewayTarget
} from './api-key-gateway-request'
import type { ApiKeyGrant } from './api-key-grants'

export type ApiKeyGatewayRequest = {
  target: ApiKeyGatewayTarget
  method: string
  /** `IncomingMessage.rawHeaders`: name, value, name, value. */
  rawHeaders: readonly string[]
  body: Buffer
  /** Whether the grant still holds; asked again right before the use is counted and sent. */
  isLive: () => boolean
}

/** Counts one request under the grant, before anything is sent, or refuses it past the limit. */
export async function countGrantRequest(
  deps: Pick<ApiKeyAgentDeps, 'store'>,
  entry: ApiKeyEntry,
  approval: ApiKeyGrant['approval']
): Promise<ApiKeyApproval> {
  // The limit is the key's as stored when the use is counted, not `entry`'s from the read before.
  const counted = await deps.store.countUse(entry.id, 'within-limit')
  if (counted.ok) {
    return { allowed: true, approval }
  }
  return counted.reason === 'over-limit'
    ? {
        allowed: false,
        approval: 'denied',
        status: 'daily_limit_reached',
        detail: `${entry.name} reached its daily limit of ${counted.limit} uses (${counted.count} today), so Orca refuses programs' requests with it until midnight. Ask the user to raise the limit in Settings > API keys, or use \`orca http --key ${entry.name}\`, which asks the user for each call.`
      }
    : {
        allowed: false,
        approval: 'none',
        status: 'failed',
        detail: `Orca could not count today's uses of ${entry.name}.`
      }
}

/** A `keys run` grant holds until the key turns to never; a bot's, while the key still allows it. */
export function grantStillAllowed(entry: ApiKeyEntry, grant: ApiKeyGrant): boolean {
  if (!entry.envAllowed) {
    return false
  }
  const access = decideBrowserPasswordAgentAccess(entry.agentAccess, grant.caller)
  return grant.launch === 'bot-launch' ? access === 'allow' : access !== 'never'
}

export async function sendThroughGrant(
  deps: ApiKeyAgentDeps,
  grant: ApiKeyGrant,
  request: ApiKeyGatewayRequest
): Promise<ApiKeyHttpResult> {
  const method = request.method.toUpperCase()
  const refuse = async (
    entry: ApiKeyEntry | null,
    status: 'no_key' | 'denied' | 'invalid_request' | 'failed',
    detail: string
  ): Promise<ApiKeyHttpResult> => {
    await deps.audit.append({
      at: deps.now(),
      entryId: entry?.id ?? null,
      keyName: entry?.name ?? grant.keyName,
      caller: grant.caller,
      action: 'key-http',
      approval: 'none',
      host: request.target.host.slice(0, 256),
      method,
      launch: grant.launch,
      ...(grant.program ? { program: grant.program } : {}),
      result: status
    })
    return { status, detail }
  }
  const list = await deps.store.list()
  if (!list.ok) {
    return refuse(null, 'failed', 'Orca could not read its API keys.')
  }
  const entry = list.value.find((candidate) => candidate.id === grant.entryId)
  if (!entry) {
    return refuse(null, 'no_key', `${grant.keyName} is no longer in Orca.`)
  }
  if (!grantStillAllowed(entry, grant)) {
    return refuse(
      entry,
      'denied',
      `The user changed ${entry.name} (Settings > API keys) so this program may no longer use it.`
    )
  }
  const url = apiKeyGatewayUpstreamUrl(request.target, entry.attach, deps.allowLoopbackHttp)
  if (url === null) {
    return refuse(entry, 'invalid_request', 'The path does not make a valid URL on that host.')
  }
  const approval = grant.approval
  const grantEnded = 'This key grant ended (its program exited, or it ran out of time).'
  return sendWithApiKey(
    deps,
    entry,
    grant.caller,
    {
      url,
      method,
      headers: apiKeyGatewayHeaderLines(request.rawHeaders, entry.attach),
      ...(request.body.length > 0 ? { body: request.body.toString('base64') } : {})
    },
    {
      // Why: the program can exit while the key is read, and its grant ends with it.
      approve: async () =>
        request.isLive()
          ? countGrantRequest(deps, entry, approval)
          : { allowed: false, approval: 'none', status: 'denied', detail: grantEnded },
      // Why again: the program can exit, or the key change, while Orca reads the key's value.
      recheck: (current) =>
        !request.isLive()
          ? grantEnded
          : grantStillAllowed(current, grant)
            ? null
            : `The user changed ${entry.name} (Settings > API keys) so this program may no longer use it.`,
      grant: { launch: grant.launch, ...(grant.program ? { program: grant.program } : {}) }
    }
  )
}
