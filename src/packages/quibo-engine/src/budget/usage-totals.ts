import type { Queryable, UsageGrouping, UsageQuery, UsageTotal } from '../contracts'

const ENDED = 'coalesce(u.ended_at, u.recorded_at)'
const KEYS: Record<UsageGrouping, string> = {
  ticket: 'u.ticket_id',
  model: 'u.model',
  agent: 'u.agent',
  week: `to_char(date_trunc('week', ${ENDED} AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`
}

type Row = {
  key: string | null
  sessions: number
  unknown_sessions: number
  input: number | null
  output: number | null
  cache_read: number | null
  cache_write: number | null
  cost: number | null
}

/** Summed in SQL, where `sum` skips unknown values and is null when nothing is known. */
export async function usageTotals(db: Queryable, query: UsageQuery): Promise<UsageTotal[]> {
  const rows = await db.query<Row>(
    `SELECT ${KEYS[query.by]} AS key,
       count(DISTINCT u.session_uid) AS sessions,
       count(DISTINCT u.session_uid) FILTER (WHERE u.unknown IS NOT NULL) AS unknown_sessions,
       sum(u.input_tokens) AS input, sum(u.output_tokens) AS output,
       sum(u.cache_read_tokens) AS cache_read, sum(u.cache_write_tokens) AS cache_write,
       sum(u.cost_usd) AS cost
     FROM session_usage u
     WHERE ($1::text IS NULL OR u.ticket_id = $1)
       AND ($2::timestamptz IS NULL OR ${ENDED} >= $2)
       AND ($3::timestamptz IS NULL OR ${ENDED} < $3)
     GROUP BY 1 ORDER BY 1 NULLS LAST`,
    [query.ticketId ?? null, query.from ?? null, query.to ?? null]
  )
  return rows.map((row) => ({
    key: row.key,
    sessions: row.sessions,
    unknownSessions: row.unknown_sessions,
    tokens:
      row.input === null
        ? null
        : {
            input: row.input,
            output: row.output ?? 0,
            cacheRead: row.cache_read ?? 0,
            cacheWrite: row.cache_write ?? 0
          },
    cost: row.cost
  }))
}
