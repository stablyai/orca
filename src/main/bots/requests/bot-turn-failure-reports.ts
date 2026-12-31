// A chat reads as failed before Orca knows why and whether it goes on by itself.
const reports = new Map<string, Promise<unknown>>()

export function trackBotTurnFailure(sessionId: string, report: Promise<unknown>): void {
  const all = Promise.allSettled([reports.get(sessionId), report]).then(() => {
    if (reports.get(sessionId) === all) {
      reports.delete(sessionId)
    }
  })
  reports.set(sessionId, all)
}

/** Settles once every failure seen so far in this chat is classified. */
export function botTurnFailuresReported(sessionId: string): Promise<unknown> | undefined {
  return reports.get(sessionId)
}
