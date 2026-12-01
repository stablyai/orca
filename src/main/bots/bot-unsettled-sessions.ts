type Session = { id: string; release: (id: string) => Promise<void> }

/** A timed-out background chat still owns its bot while the host reports work. */
export class UnsettledBotSessions {
  private readonly byBot = new Map<string, Set<Session>>()
  private readonly forgetListeners = new Set<(botId: string) => void>()

  finish(
    botId: string,
    id: string,
    turnRunning: (id: string) => boolean,
    release: Session['release']
  ): void {
    if (!turnRunning(id)) {
      void release(id)
      return
    }
    const sessions = this.byBot.get(botId) ?? new Set<Session>()
    sessions.add({ id, release })
    this.byBot.set(botId, sessions)
  }

  has(botId: string, turnRunning: (id: string) => boolean): boolean {
    const sessions = this.byBot.get(botId)
    if (!sessions) {
      return false
    }
    for (const session of sessions) {
      if (!turnRunning(session.id)) {
        sessions.delete(session)
        void session.release(session.id)
      }
    }
    if (sessions.size === 0) {
      this.byBot.delete(botId)
    }
    return sessions.size !== 0
  }

  prune(turnRunning: (id: string) => boolean): void {
    for (const botId of this.byBot.keys()) {
      this.has(botId, turnRunning)
    }
  }

  /** Notifies background runners when a bot is removed so they can drop per-bot holds and work. */
  onForget(listener: (botId: string) => void): () => void {
    this.forgetListeners.add(listener)
    return () => this.forgetListeners.delete(listener)
  }

  forget(botId: string): void {
    this.byBot.delete(botId)
    for (const listener of this.forgetListeners) {
      listener(botId)
    }
  }
}
