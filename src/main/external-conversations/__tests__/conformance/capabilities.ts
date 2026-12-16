// Reuses the production desktop capability tables for conformance checks (design section 3.3).
import {
  LOCAL_CONNECTOR_CAPABILITIES,
  type ChatCapabilities,
  type LocalConnectorSource
} from '../../../local-connectors/capabilities'

export type AdapterId = LocalConnectorSource
export type { ChatCapabilities }

export const DESKTOP_CAPABILITIES: Record<AdapterId, ChatCapabilities> =
  LOCAL_CONNECTOR_CAPABILITIES

export type CapabilityNeed =
  | 'buttons'
  | 'no-buttons'
  | 'edit'
  | 'remove'
  | 'groups'
  | 'threads'
  | 'reactions-add'
  | 'reactions-remove'
  | 'hearsBots'
  | 'postFirst'
  | 'fileIn'
  | 'fileOut'
  | 'remoteConsumer'

export function satisfiesNeed(can: ChatCapabilities, need: CapabilityNeed): boolean {
  switch (need) {
    case 'buttons':
      return can.buttons
    case 'no-buttons':
      return !can.buttons
    case 'edit':
      return can.edit
    case 'remove':
      return can.remove
    case 'groups':
      return can.groups
    case 'threads':
      return can.threads !== 'none'
    case 'reactions-add':
      return can.reactions !== 'none'
    case 'reactions-remove':
      return can.reactions === 'add-remove'
    case 'hearsBots':
      return can.hearsBots
    case 'postFirst':
      return can.postFirst
    case 'fileIn':
      return can.fileIn !== null
    case 'fileOut':
      return can.fileOut !== null
    case 'remoteConsumer':
      return can.remoteConsumer
  }
}

export function missingCapabilities(
  can: ChatCapabilities,
  needs: readonly CapabilityNeed[] | undefined
): CapabilityNeed[] {
  if (!needs || needs.length === 0) {
    return []
  }
  return needs.filter((need) => !satisfiesNeed(can, need))
}
