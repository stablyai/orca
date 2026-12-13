import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { MobileBotFavorites } from './mobile-bot-favorites'

/** Keep a relayed computer's identity when the route to it changes. */
export function mobileBotPlaceKey(
  route: string,
  host: ExecutionHostId,
  installationId?: string
): string {
  return host !== LOCAL_EXECUTION_HOST_ID && installationId ? `install:${installationId}` : route
}

export function mobileBotRowKey(place: string, kind: 'bot' | 'group', id: string): string {
  return `${place}\n${kind}:${id}`
}

export function favoriteBotRows<T>(
  rows: readonly T[],
  favorites: MobileBotFavorites | undefined,
  searching: boolean,
  keyOf: (row: T) => string,
  needsAttention: (row: T) => boolean
) {
  if (!favorites?.keys.size || searching) {
    return { rows, pinned: [], rest: rows, hiddenAttention: 0 }
  }
  const pinned: T[] = []
  const rest: T[] = []
  let hiddenAttention = 0
  for (const row of rows) {
    if (favorites.keys.has(keyOf(row))) {
      pinned.push(row)
    } else if (!favorites.only) {
      rest.push(row)
    } else if (needsAttention(row)) {
      hiddenAttention++
    }
  }
  return { rows: favorites.only ? pinned : [...pinned, ...rest], pinned, rest, hiddenAttention }
}
