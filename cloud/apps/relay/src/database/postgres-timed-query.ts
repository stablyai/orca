import { performance } from 'node:perf_hooks'
import type pg from 'pg'
import { noteConnectionStatement } from './postgres-connection-latency.js'
import { noteStickySlotStatement } from './sticky-slot-statements.js'

// A per-query read timeout, when the cell's switch overrides the pool's (pg reads
// `query_timeout` from a query config object first). Undefined keeps the pool's.
export type PostgresQueryTimeout = () => number | undefined

export async function timedQuery(
  client: pg.PoolClient,
  connectionId: number,
  text: string,
  values: unknown[] | undefined,
  queryTimeout: PostgresQueryTimeout | undefined
): Promise<pg.QueryResult> {
  const startedAt = performance.now()
  try {
    const timeout = queryTimeout?.()
    if (timeout === undefined) {
      return values === undefined ? await client.query(text) : await client.query(text, values)
    }
    // pg@8.22 reads it at client.js:660; @types/pg does not declare it on QueryConfig.
    const config: pg.QueryConfig & { query_timeout: number } = {
      text,
      ...(values === undefined ? {} : { values }),
      query_timeout: timeout
    }
    return await client.query(config)
  } finally {
    const durationMs = performance.now() - startedAt
    noteStickySlotStatement(durationMs, connectionId)
    noteConnectionStatement(client, durationMs)
  }
}
