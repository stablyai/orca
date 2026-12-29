import { settledThreadKey } from './thread-keys'
import type { DirectHosts, SavedThread } from './thread-record'

export function sameThreadTurn(row: SavedThread, saved: SavedThread): boolean {
  return row.turn ? saved.turn === row.turn : !!row.at && saved.at === row.at
}

// A pane can be reused. Older hosts without turn clocks need the exact activity timestamp.
export function providerForSameTurn(
  rows: ReadonlyMap<string, SavedThread>,
  directHosts?: DirectHosts
) {
  let byPane: Map<string, SavedThread[]> | undefined
  return (
    row: SavedThread,
    newer?: ReadonlyMap<string, SavedThread>,
    liveKeys?: ReadonlySet<string | undefined>
  ): SavedThread => {
    if (row.chat || row.provider || (!row.turn && !row.at)) {
      return row
    }
    if (!byPane) {
      byPane = new Map()
      for (const saved of rows.values()) {
        if (!saved.provider) {
          continue
        }
        const group = byPane.get(saved.pane)
        if (group) {
          group.push(saved)
        } else {
          byPane.set(saved.pane, [saved])
        }
      }
    }
    let match: SavedThread | undefined
    for (const saved of byPane.get(row.pane) ?? []) {
      if (
        newer?.has(saved.key) ||
        (saved.host !== row.host &&
          (liveKeys?.has(saved.key) ||
            (directHosts?.get(row.host) !== saved.host &&
              directHosts?.get(saved.host) !== row.host))) ||
        (saved.workspace !== row.workspace && saved.host !== row.host) ||
        saved.agent !== row.agent ||
        !sameThreadTurn(row, saved)
      ) {
        continue
      }
      if (match) {
        return row
      }
      match = saved
    }
    if (!match) {
      return row
    }
    const moved = match.host !== row.host || match.workspace !== row.workspace
    const key = moved ? settledThreadKey({ ...row, provider: match.provider }) : match.key
    return moved && liveKeys?.has(key) ? row : { ...row, key, provider: match.provider }
  }
}
