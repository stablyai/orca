import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredAgentSessionReadOwner } from './structured-agent-session-read-owner-contract'
import {
  getOrCreateSpeculativeStructuredReadOwner,
  getOrCreateStructuredReadOwner,
  structuredReadOwnerKey
} from './structured-agent-session-read-owner-registry'
import { createReadOwner } from './structured-agent-session-read-owner-create'

export function getStructuredAgentSessionReadOwner(
  sessionId: string,
  target: RuntimeClientTarget | null,
  unroutableHost = ''
): StructuredAgentSessionReadOwner {
  const key = structuredReadOwnerKey(sessionId, target, unroutableHost)
  return getOrCreateStructuredReadOwner(key, (initialSnapshot) =>
    createReadOwner(key, sessionId, target, initialSnapshot)
  )
}

/** Render-phase lookup: keeps cold misses out of the strong registry until retain, subscribe or activate commits. */
export function getSpeculativeStructuredAgentSessionReadOwner(
  sessionId: string,
  target: RuntimeClientTarget | null,
  unroutableHost = ''
): StructuredAgentSessionReadOwner {
  const key = structuredReadOwnerKey(sessionId, target, unroutableHost)
  return getOrCreateSpeculativeStructuredReadOwner(key, (initialSnapshot) =>
    createReadOwner(key, sessionId, target, initialSnapshot)
  )
}
