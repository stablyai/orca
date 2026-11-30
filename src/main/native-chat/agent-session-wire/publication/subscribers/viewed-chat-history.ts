const MIN_PRUNE_SIZE = 64

/** Chats a client subscribed to since the host started, kept only while `kept` holds (an open tab or a live
 *  subscriber), so the set follows open tabs rather than every chat ever opened. Pruning runs when the set
 *  doubles, so each subscribe costs amortized O(1). */
export class ViewedChatHistory {
  private readonly ids = new Set<string>()
  private pruneAt = MIN_PRUNE_SIZE

  /** `openAtStart` names the chats whose tabs were open when the host started: a window that outlived a host
   *  restart may still hold them loaded, so they count as shown. */
  constructor(
    private readonly kept: (sessionId: string) => boolean,
    openAtStart: Iterable<string>
  ) {
    for (const id of openAtStart) {
      this.ids.add(id)
    }
    this.pruneAt = Math.max(MIN_PRUNE_SIZE, this.ids.size * 2)
  }

  get size(): number {
    return this.ids.size
  }

  note(sessionId: string): void {
    this.ids.add(sessionId)
    if (this.ids.size >= this.pruneAt) {
      for (const id of this.ids) {
        // The chat being subscribed isn't registered as a subscriber yet.
        if (id !== sessionId && !this.kept(id)) {
          this.ids.delete(id)
        }
      }
      this.pruneAt = Math.max(MIN_PRUNE_SIZE, this.ids.size * 2)
    }
  }

  has(sessionId: string): boolean {
    if (!this.ids.has(sessionId)) {
      return false
    }
    if (this.kept(sessionId)) {
      return true
    }
    this.ids.delete(sessionId)
    return false
  }
}
