// Row identity → transcript index. The pending-update queue replays in transcript order, not
// mount order: virtualization and stream completion mount rows out of sequence. The page list
// publishes its row keys; a fence's host reads its own row's index when it feeds.
const ranks = new Map<string, number>()

export function publishMobileA2uiTranscriptOrder(keys: readonly string[]): void {
  ranks.clear()
  keys.forEach((key, at) => ranks.set(key, at))
}

export function mobileA2uiTranscriptOrder(rowKey: string | undefined): number | undefined {
  return rowKey === undefined ? undefined : ranks.get(rowKey)
}
