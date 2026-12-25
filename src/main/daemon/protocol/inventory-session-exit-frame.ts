import type { InventorySessionExit } from './daemon-rpc-contract'

export function isInventorySessionExit(value: unknown): value is InventorySessionExit {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'inventorySessionExit' &&
    'watchIds' in value &&
    Array.isArray(value.watchIds) &&
    value.watchIds.length <= 8 &&
    value.watchIds.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 64) &&
    'sessionId' in value &&
    typeof value.sessionId === 'string' &&
    (!('incarnationId' in value) || typeof value.incarnationId === 'string')
  )
}
