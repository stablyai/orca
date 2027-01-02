/** Counts rows for SQLite, but a table under 100 keeps no count: it would be read end to end even once it has thousands (#103147). */
export const REFRESH_PLANNER_STATISTICS_SQL = `
  PRAGMA analysis_limit = 400;
  PRAGMA optimize = 0x10002;
  ANALYZE sqlite_schema; -- creates sqlite_stat1 in a new file
  DELETE FROM sqlite_stat1 WHERE CAST(stat AS INTEGER) < 100;
  ANALYZE sqlite_schema; -- loads what is left
`
