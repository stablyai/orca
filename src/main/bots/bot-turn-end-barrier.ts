// A session's next bot turn waits for the previous turn's end work to finish.
export function createBotTurnEndBarrier() {
  const pending = new Map<string, Promise<void>>()
  return {
    wait: async (sessionId: string): Promise<void> => {
      await pending.get(sessionId)?.catch(() => {})
    },
    track: (sessionId: string, ending: Promise<unknown>): void => {
      const settled = ending.then(() => undefined)
      pending.set(sessionId, settled)
      void settled
        .finally(() => {
          if (pending.get(sessionId) === settled) {
            pending.delete(sessionId)
          }
        })
        .catch(() => {})
    }
  }
}
