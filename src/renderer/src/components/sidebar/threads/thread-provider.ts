import type { SavedThread } from './thread-record'

// A pane can be reused. Older hosts without turn clocks need the exact activity timestamp.
export function providerForSameTurn(rows: ReadonlyMap<string, SavedThread>) {
  let byPane: Map<string, SavedThread[]> | undefined
  return (row: SavedThread, newer?: ReadonlyMap<string, SavedThread>): SavedThread => {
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
        saved.host !== row.host ||
        saved.workspace !== row.workspace ||
        saved.agent !== row.agent ||
        (row.turn ? saved.turn !== row.turn : saved.at !== row.at)
      ) {
        continue
      }
      if (match) {
        return row
      }
      match = saved
    }
    return match ? { ...row, key: match.key, provider: match.provider } : row
  }
}
