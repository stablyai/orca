// Covers a slow launch and its retries; past it the creator has subscribed or left.
const CREATOR_READS_MS = 120_000

/** Which sessions have a reader for prompt suggestions; a launch enables them only for one. */
export class ClaudePromptSuggestionReaders {
  private readonly subscribed = new Set<string>()
  /** Until when a person's create counts its client as a reader; it subscribes once the chat exists. */
  private readonly createdUntil = new Map<string, number>()

  constructor(private readonly now: () => number) {}

  setSubscribed(sessionId: string, subscribed: boolean): void {
    if (subscribed) {
      this.subscribed.add(sessionId)
    } else {
      this.subscribed.delete(sessionId)
    }
  }

  createdByReader(sessionId: string): void {
    const now = this.now()
    for (const [id, until] of this.createdUntil) {
      if (until <= now) {
        this.createdUntil.delete(id)
      }
    }
    this.createdUntil.set(sessionId, now + CREATOR_READS_MS)
  }

  subscribedTo(sessionId: string): boolean {
    return this.subscribed.has(sessionId)
  }

  readsLaunch(sessionId: string): boolean {
    return this.subscribed.has(sessionId) || (this.createdUntil.get(sessionId) ?? 0) > this.now()
  }
}
