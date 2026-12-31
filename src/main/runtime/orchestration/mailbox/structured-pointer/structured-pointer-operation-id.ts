/** Host-shaped agent-session operation ids: the host admits a new id only near its embedded time. */

import { randomBytes } from 'node:crypto'

export function mintAgentSessionOperationId(now: number): string {
  return `${String(now).padStart(13, '0')}-${randomBytes(16).toString('hex')}`
}

/** A folded card's id ends in 00. Until the chat's journal has the card, its message at `index` holds
 *  the same id ending in that index: a build that knows cards finds the card from it, and one that
 *  doesn't resends that message alone under it. */
export function structuredMailCardMemberId(cardOperationId: string, index: number): string {
  return `${cardOperationId.slice(0, -2)}${index.toString(16).padStart(2, '0')}`
}

export function structuredMailCardIdOf(operationId: string): string {
  return structuredMailCardMemberId(operationId, 0)
}
