/** The runtime owns workers, never a writable connection or a retained chat projection. */
export type JournalSqlDatabaseOptions = {
  readerPath?: string
  onMaintenanceError: (error: unknown, sessionId?: string) => void
  /** Each periodic maintenance pass, for owners that recover their own work on it. */
  onMaintenanceTick?: () => void
}
