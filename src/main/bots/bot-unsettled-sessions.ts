// Tracks per-bot background sessions still reported running after Stop timed out, blocking only the same bot.
export class UnsettledBotSessions {
  private readonly sessions = new Map<string, string>()

  mark(botId: string, sessionId: string): void {
    this.sessions.set(botId, sessionId)
  }

  has(
    botId: string,
    turnRunning: (sessionId: string) => boolean,
    onIdle: (sessionId: string) => void
  ): boolean {
    const sessionId = this.sessions.get(botId)
    if (!sessionId) {
      return false
    }
    if (!turnRunning(sessionId)) {
      this.sessions.delete(botId)
      onIdle(sessionId)
      return false
    }
    return true
  }

  prune(turnRunning: (sessionId: string) => boolean, onIdle: (sessionId: string) => void): void {
    for (const [botId, sessionId] of this.sessions) {
      if (!turnRunning(sessionId)) {
        this.sessions.delete(botId)
        onIdle(sessionId)
      }
    }
  }

  /** Marks `sessionId` unsettled if still running; otherwise calls `release`. */
  finish(
    botId: string,
    sessionId: string,
    turnRunning: (sessionId: string) => boolean,
    release: (sessionId: string) => void
  ): void {
    if (turnRunning(sessionId)) {
      this.sessions.set(botId, sessionId)
    } else {
      release(sessionId)
    }
  }
}
