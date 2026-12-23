/** How long an agent that came up before a final hold may still release it. */
const READY_MARK_MS = 60_000

/** Tracks which status edges bring a chat a new running agent. */
export class StructuredMailAgentCameUp {
  /** The fence each chat's agent was last seen running under. */
  private readonly runningFences = new Map<string, number | null>()
  /** Chats whose new agent found no final hold: the next one recorded is released once. */
  private readonly readySessions = new Map<string, number>()

  /** Whether no agent ran at the last edge or it now runs under a new fence. */
  edge(sessionId: string, running: boolean, fence: number | null): boolean {
    if (!running) {
      this.forget(sessionId)
      return false
    }
    const cameUp = this.runningFences.get(sessionId) !== fence
    this.runningFences.set(sessionId, fence)
    return cameUp
  }

  /** Marks expire after the race they cover, so chats that never fail drop off. */
  mark(sessionId: string, now: number): void {
    this.readySessions.delete(sessionId)
    this.readySessions.set(sessionId, now + READY_MARK_MS)
    for (const [oldest, expires] of this.readySessions) {
      if (expires > now) {
        break
      }
      this.readySessions.delete(oldest)
    }
  }

  take(sessionId: string, now = Date.now()): boolean {
    const expires = this.readySessions.get(sessionId)
    this.readySessions.delete(sessionId)
    return expires !== undefined && expires > now
  }

  forget(sessionId: string): void {
    this.runningFences.delete(sessionId)
    this.readySessions.delete(sessionId)
  }
}
