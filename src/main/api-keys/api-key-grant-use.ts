/**
 * One request a program sends through the gateway under a live grant. The grant stands for the
 * approval given when it was made, so nobody is asked again; the key as it is now still decides the
 * rest: its hosts, its slot, whether env use is still on, and whether its rule still lets this caller
 * in. The request then takes the same path as `orca http --key` (`sendWithApiKey`).
 */
import type { ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import type { ApiKeyHttpResult } from '../../shared/api-keys/api-key-call-types'
import { decideBrowserPasswordAgentAccess } from '../browser-passwords/browser-password-agent-access-rule'
import { sendWithApiKey, type ApiKeyAgentDeps } from './api-key-agent'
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
  const list = deps.store.list()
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
      approve: async () => ({ allowed: true, approval }),
      grant: { launch: grant.launch, ...(grant.program ? { program: grant.program } : {}) }
    }
  )
}
