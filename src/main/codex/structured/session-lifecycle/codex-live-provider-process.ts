import type { CodexAcquisitionRegistry, CodexSession } from './codex-structured-session-state'

/** True while this generation still holds a usable provider connection. */
export function codexHoldsLiveProviderProcess(
  sessions: ReadonlyMap<string, CodexSession>,
  acquisitions: Pick<CodexAcquisitionRegistry, 'get'>
): (sessionId: string, acquisitionGeneration: string) => boolean {
  return (sessionId, acquisitionGeneration) => {
    const session = sessions.get(sessionId)
    const starting = acquisitions.get(sessionId)
    if (starting?.acquisitionGeneration === acquisitionGeneration) {
      const connection = starting.window.connection
      return (
        !starting.exitProven &&
        (connection?.pid !== undefined || (connection?.external === true && !connection.closed))
      )
    }
    return (
      session?.acquisitionGeneration === acquisitionGeneration &&
      (session.connection.pid !== undefined ||
        (session.connection.external === true && !session.connection.closed)) &&
      !session.ended &&
      session.exitObservedAt === undefined
    )
  }
}
