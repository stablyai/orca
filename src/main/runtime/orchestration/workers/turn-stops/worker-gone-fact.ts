/** What the report of a worker gone carries. */
export type WorkerGoneFact =
  | 'from'
  | 'lastOutput'
  | 'cause'
  | 'warning'
  | 'leftover'
  | 'neverStarted'
  | 'restartsOnMail'
  | 'midTurn'
  | 'agentUnresponsive'
  | 'startFailureKind'
