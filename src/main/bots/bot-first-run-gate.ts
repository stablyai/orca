// A bot's first run ends when the owner's turn ends, or when its SOUL.md was set up outside the
// chat. The end is a store write: when that write fails, the rules must not come back, and it is
// tried again until it lands — the bot home's end note carries it over a restart meanwhile.
export type BotFirstRunGate = {
  /** The rules a turn of a bot in first run rides; null once its first run is over. */
  rules: (botId: string, sessionId: string) => string | null
  /** The bot's first run ends here. */
  ended: (botId: string, sessionId: string) => void
  /** Loads an end this runtime does not know yet — one a restart forgot — from the bot home's
   *  note; present only when a host keeps notes. */
  recall?: (botId: string) => Promise<void>
}

export function createBotFirstRunGate(deps: {
  /** The rules a bot in first run rides each turn. */
  rules: string
  /** Whether the store still says the bot is in first run in that session. */
  inFirstRun: (botId: string, sessionId: string) => boolean
  /** Ends the first run in the store; rejects when the write could not be made. */
  endFirstRun: (botId: string) => Promise<void>
  /** The bot home's note of a first run the store could not end: read back after a restart, where
   *  this runtime's memory of the failed write is lost. Null when a host keeps no notes. */
  endNote?: {
    /** The bot the home's note names, or null when it carries none it names. */
    read: (botId: string) => Promise<string | null>
    /** Leaves the note; rejects when the write could not be made. */
    leave: (botId: string) => Promise<void>
  }
}): BotFirstRunGate {
  const ended = new Set<string>()
  const { endNote } = deps
  const write = (botId: string, sessionId: string): void => {
    if (!deps.inFirstRun(botId, sessionId)) {
      return
    }
    ended.add(botId)
    void deps.endFirstRun(botId).catch((error: unknown) => {
      console.warn("[bots] ending a bot's first run failed", botId, error)
      return endNote?.leave(botId).catch((noteError: unknown) => {
        console.warn("[bots] leaving a bot's first-run end note failed", botId, noteError)
      })
    })
  }
  return {
    rules: (botId, sessionId) => {
      if (ended.has(botId)) {
        // The write failed earlier: the rules stay off, and it is tried again so the end outlives
        // this run.
        write(botId, sessionId)
        return null
      }
      return deps.inFirstRun(botId, sessionId) ? deps.rules : null
    },
    ended: write,
    ...(endNote
      ? {
          recall: async (botId: string) => {
            const noted = await endNote.read(botId)
            if (noted === botId) {
              ended.add(botId)
            }
          }
        }
      : {})
  }
}
