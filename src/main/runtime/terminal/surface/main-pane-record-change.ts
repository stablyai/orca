// A terminal record's update re-composes main's panes that bind it when what they read of it changed.

/** What main's composed panes read from a terminal record (terminalHoldsPane and liveness). */
export type MainPaneRecordFacts = {
  connected: boolean
  incarnationId: string | null
  worktreeId: string
}

/** The facts of a record before an update; undefined for a record not yet made. */
export function mainPaneRecordFacts(
  record: MainPaneRecordFacts | undefined
): MainPaneRecordFacts | undefined {
  return (
    record && {
      connected: record.connected,
      incarnationId: record.incarnationId,
      worktreeId: record.worktreeId
    }
  )
}

export function sameMainPaneRecordFacts(a: MainPaneRecordFacts, b: MainPaneRecordFacts): boolean {
  return (
    a.connected === b.connected &&
    a.incarnationId === b.incarnationId &&
    a.worktreeId === b.worktreeId
  )
}
