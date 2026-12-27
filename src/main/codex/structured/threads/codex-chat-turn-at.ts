/** The chat's turn running at a time (seconds): the last of its turns started by then. */
export function codexChatTurnAt(
  turnIds: readonly string[] | undefined,
  starts: ReadonlyMap<string, number> | undefined
): (startedAt: unknown) => string | undefined {
  const turns: [string, number][] = []
  // Transcript order breaks same-second ties: the later turn wins.
  for (const id of turnIds ?? []) {
    const start = starts?.get(id)
    if (start !== undefined) {
      turns.push([id, start])
    }
  }
  turns.sort(([, a], [, b]) => a - b)
  return (startedAt) => {
    if (typeof startedAt !== 'number') {
      return undefined
    }
    let low = 0,
      high = turns.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (turns[mid]![1] <= startedAt) {
        low = mid + 1
      } else {
        high = mid
      }
    }
    return low === 0 ? undefined : turns[low - 1]![0]
  }
}
