// A prompt's or option's id as the cloud takes it: its ids are opaque and at most maxOpaqueIdLength,
// while an agent's journal ids are not bounded (a relayed opencode2 question's exceeds it).
import { createHash } from 'node:crypto'
import { CONNECTOR_PROMPT_LIMITS } from '../../shared/connectors/connector-cloud-contract'

export const fitsConnectorId = (id: string): boolean =>
  id.length > 0 && id.length <= CONNECTOR_PROMPT_LIMITS.maxOpaqueIdLength

/** The id itself when it fits, else its digest; an answer names it back by the same. */
export function connectorWireId(id: string): string {
  return fitsConnectorId(id) ? id : `digest:${createHash('sha256').update(id).digest('base64url')}`
}
