import { createContext } from 'react'

/** `useNativeChatViewMemory` without a tab (a terminal's chat): kept while the pane's chat view stays mounted. */
export const NativeChatPaneViewMemoryContext = createContext<Map<string, unknown> | null>(null)

export function readNativeChatPaneViewMemory<T>(
  pane: Map<string, unknown> | null,
  key: string
): T | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each key is written only by the hook that reads it with this T.
  return pane?.get(key) as T | undefined
}

export function writeNativeChatPaneViewMemory(
  pane: Map<string, unknown>,
  key: string,
  value: unknown,
  keepNewest?: number
): void {
  pane.delete(key)
  if (value !== undefined) {
    pane.set(key, value)
    if (keepNewest !== undefined) {
      dropOldestBeyond(pane, key, keepNewest)
    }
  }
}

/** Keys sharing this key's prefix (up to its first ':') beyond the newest few, except values still in flight. */
export function dropOldestBeyond(record: Map<string, unknown>, key: string, keep: number): void {
  const prefix = key.slice(0, key.indexOf(':') + 1)
  const group = [...record]
    .filter(([entry, value]) => entry.startsWith(prefix) && !isInFlight(value))
    .map(([entry]) => entry)
  for (const stale of group.slice(0, Math.max(0, group.length - keep))) {
    record.delete(stale)
  }
}

function isInFlight(value: unknown): boolean {
  return (
    typeof value === 'object' && value !== null && 'inFlight' in value && value.inFlight === true
  )
}
