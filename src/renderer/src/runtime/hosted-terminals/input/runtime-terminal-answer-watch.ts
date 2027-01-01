const openWatches = new Map<string, Promise<boolean>[][]>()

/** Chat sends to one terminal run one after another, so an answer goes to the oldest open watch; an unwatched retry's may too. */
export function noteRuntimePtyAnswer(ptyId: string, accepted: Promise<boolean>): void {
  openWatches.get(ptyId)?.[0]?.push(accepted)
}

/** Collects a server's answers without delaying a write. Call the result once the last write left. */
export function watchRuntimePtyAnswers(ptyId: string): () => Promise<boolean> {
  const answers: Promise<boolean>[] = []
  openWatches.set(ptyId, [...(openWatches.get(ptyId) ?? []), answers])
  return async () => {
    const others = (openWatches.get(ptyId) ?? []).filter((open) => open !== answers)
    if (others.length > 0) {
      openWatches.set(ptyId, others)
    } else {
      openWatches.delete(ptyId)
    }
    return !(await Promise.all(answers)).includes(false)
  }
}
