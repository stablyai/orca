// A bot's first run ends when the owner's turn ends, or when its SOUL.md was set up outside the
// chat. Both writes race: once either the store or the bot home acknowledges the end, it survives
// a restart; a kill before any acknowledgement loses it like any unacknowledged write (state is
// kept at the last acknowledged write — the same contract bot.json's avatar revision follows).
export type BotFirstRunGate = {
  /** The rules a turn of a bot in first run rides; null once its first run is over. */
  rules: (botId: string, sessionId: string) => string | null
  /** The bot's first run ends here; resolves after an end is durable in the store or bot home. */
  ended: (botId: string, sessionId: string) => Promise<void>
  /** Loads an end this runtime does not know yet — one a restart forgot — from the bot home's
   *  note; present only when a host keeps notes. */
  recall?: (botId: string, sessionId: string) => Promise<void>
}

export function createBotFirstRunGate(deps: {
  /** The rules a bot in first run rides each turn. */
  rules: string
  /** Whether the store still says the bot is in first run in that session. */
  inFirstRun: (botId: string, sessionId: string) => boolean
  /** Ends the first run in the store; rejects when the write could not be made. */
  endFirstRun: (botId: string) => Promise<void>
  /** The bot home's note of a first run end, read back after a restart. */
  endNote?: {
    /** The bot the home's note names, or null when it carries none it names. */
    read: (botId: string) => Promise<string | null>
    /** Leaves the note; rejects when the write could not be made. */
    leave: (botId: string) => Promise<void>
  }
}): BotFirstRunGate {
  const ended = new Set<string>()
  const pending = new Map<string, Promise<void>>()
  const { endNote } = deps
  const write = (botId: string, sessionId: string): Promise<void> => {
    if (!deps.inFirstRun(botId, sessionId)) {
      return Promise.resolve()
    }
    ended.add(botId)
    const existing = pending.get(botId)
    if (existing) {
      return existing
    }
    const attempt = (async () => {
      const noteWrite = endNote
        ? endNote.leave(botId).then(
            () => true,
            (error: unknown) => {
              console.warn("[bots] leaving a bot's first-run end note failed", botId, error)
              return false
            }
          )
        : null
      let storeError: unknown
      const storeWrite = deps.endFirstRun(botId).then(
        () => true,
        (error: unknown) => {
          storeError = error
          console.warn("[bots] ending a bot's first run failed", botId, error)
          return false
        }
      )
      const [noteOk, storeOk] = await Promise.all([noteWrite, storeWrite])
      if (!noteOk && !storeOk) {
        throw storeError
      }
    })()
    pending.set(botId, attempt)
    void attempt
      .finally(() => {
        if (pending.get(botId) === attempt) {
          pending.delete(botId)
        }
      })
      .catch(() => {})
    return attempt
  }
  return {
    rules: (botId, sessionId) => {
      if (ended.has(botId)) {
        return null
      }
      return deps.inFirstRun(botId, sessionId) ? deps.rules : null
    },
    ended: write,
    ...(endNote
      ? {
          recall: async (botId: string, sessionId: string) => {
            const noted = await endNote.read(botId)
            if (noted === botId) {
              ended.add(botId)
            }
            if (ended.has(botId)) {
              await write(botId, sessionId)
            }
          }
        }
      : {})
  }
}
