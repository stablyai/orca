import { createHash } from 'node:crypto'
import {
  MAX_AGENT_SESSION_PROVIDER_HANDLE_LINK_ID_LENGTH,
  isAgentSessionProviderHandleLinkId
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

/** Native ids are opaque (ACP strings, Pi paths); keep link ids bounded slugs without collapsing distinct ids. */
export function agentSessionProviderHandleLinkId(
  agent: string,
  fence: number,
  nativeId: string
): string {
  const raw = `${agent}-${fence}-${nativeId}`
  if (isAgentSessionProviderHandleLinkId(raw)) {
    return raw
  }
  const digest = createHash('sha256').update(nativeId).digest('hex').slice(0, 16)
  const slug = raw.replace(/[^A-Za-z0-9_-]/g, '_')
  return `${slug.slice(0, MAX_AGENT_SESSION_PROVIDER_HANDLE_LINK_ID_LENGTH - digest.length - 1)}-${digest}`
}
