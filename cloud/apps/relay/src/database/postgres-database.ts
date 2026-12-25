import { performance } from 'node:perf_hooks'
import type pg from 'pg'
import { type CellInventoryHoldCounts, CellInventoryHoldSamples } from './cell-inventory-hold-samples.js'
import type {
  RelayDatabase,
  RelayLockOptions,
  RelayTransactionOptions,
  SqlRow
} from './database.js'
import { recordMeasuredHold } from './measured-lock-hold.js'
import { SlowConnectionRetirement } from './postgres-connection-latency.js'
import {
  type PostgresPoolLane,
  PostgresPoolPressure,
  type PostgresPoolPressureCounts
} from './postgres-pool-pressure.js'
import { reportPostgresQueryFailure } from './postgres-query-failure.js'
import { type PostgresQueryTimeout, timedQuery } from './postgres-timed-query.js'
import { postgresTransactionErrorPhase, PostgresTransaction } from './postgres-transaction.js'
import { isPostgresReadTimeout, markRelayDatabaseError } from './relay-database-rejection-fence.js'
import {
  endsPostgresSession,
  isRelayDatabaseTransientError,
  retryablePostgresTransactionError
} from './relay-database-transient-error.js'
import { lockedStatement, postgresSql, returnsRows } from './sql-statements.js'
import { noteStickySlotPoolWait } from './sticky-slot-statements.js'

const POSTGRES_TRANSACTION_ATTEMPTS = 3
const POSTGRES_RETRY_MAX_DELAY_MS = 25

async function waitForPostgresRetry(random: () => number = Math.random): Promise<void> {
  const delayMs = Math.floor(random() * (POSTGRES_RETRY_MAX_DELAY_MS + 1))
  await new Promise((resolve) => setTimeout(resolve, delayMs))
}

export class PostgresDatabase implements RelayDatabase {
  readonly dialect = 'postgres' as const
  private readonly pressure: PostgresPoolPressure
  private readonly holds = new CellInventoryHoldSamples()
  // pg-pool hands the same client object back for the same connection.
  private readonly connectionIds = new WeakMap<pg.PoolClient, number>()
  private nextConnectionId = 1
  private readonly slowConnections: SlowConnectionRetirement | undefined

  consumeHoldCounts(): CellInventoryHoldCounts {
    return this.holds.consumeCounts()
  }

  constructor(
    private readonly pool: pg.Pool,
    private readonly queryTimeout?: PostgresQueryTimeout,
    options: { retiresSlowConnections?: boolean } = {}
  ) {
    this.pressure = new PostgresPoolPressure(pool)
    this.slowConnections = options.retiresSlowConnections ? new SlowConnectionRetirement() : undefined
  }

  async query(sql: string, params: unknown[] = []): Promise<SqlRow[]> {
    return await this.queryOnLane('general', sql, params)
  }

  async queryPriority(sql: string, params: unknown[] = []): Promise<SqlRow[]> {
    return await this.queryOnLane('priority', sql, params)
  }

  private async queryOnLane(
    lane: PostgresPoolLane,
    sql: string,
    params: unknown[]
  ): Promise<SqlRow[]> {
    const startedAt = performance.now()
    let phase: 'acquire' | 'execute' = 'acquire'
    let client: pg.PoolClient | undefined
    let lostReply: Error | undefined
    try {
      client = await this.connect(lane)
      phase = 'execute'
      const result = await timedQuery(
        client,
        this.idOfConnection(client),
        postgresSql(sql),
        params,
        this.queryTimeout
      )
      return returnsRows(sql) ? (result.rows as SqlRow[]) : [{ changes: result.rowCount ?? 0 }]
    } catch (error) {
      markRelayDatabaseError(error)
      if (isPostgresReadTimeout(error)) {
        lostReply = error
      } else if (error instanceof Error && endsPostgresSession(error)) {
        lostReply = error
      }
      reportPostgresQueryFailure({
        error,
        phase,
        sql,
        // Passed in rather than re-derived: the log has to say what the routes
        // actually did, and one classifier cannot drift from itself.
        transient: isRelayDatabaseTransientError(error),
        elapsedMs: performance.now() - startedAt,
        pool: this.pool
      })
      throw error
    } finally {
      // An error destroys the client rather than handing the next caller a dead connection.
      if (client) {
        this.release(client, lostReply)
      }
    }
  }

  async queryLocked(
    sql: string,
    params: unknown[] = [],
    options: RelayLockOptions = {}
  ): Promise<SqlRow[]> {
    try {
      // No transaction here, so options.lockTimeoutMs cannot apply: SET LOCAL
      // would be discarded at the autocommit boundary before the lock is taken.
      return await this.query(lockedStatement(sql, options), params)
    } catch (error) {
      if (
        options.failIfUnavailable &&
        String((error as { code?: unknown }).code) === '55P03'
      ) {
        if (options.measureHoldMs) {
          this.holds.recordUnavailable()
        }
        throw new Error('database_lock_unavailable')
      }
      throw error
    }
  }

  async transaction<T>(
    operation: (transaction: RelayDatabase) => Promise<T>,
    options: RelayTransactionOptions = {}
  ): Promise<T> {
    for (let attempt = 1; attempt <= POSTGRES_TRANSACTION_ATTEMPTS; attempt++) {
      const client = await this.connect()
      const connectionId = this.idOfConnection(client)
      const transaction = new PostgresTransaction(client, connectionId, this.queryTimeout)
      let lostReply: Error | undefined
      let sessionEnded: Error | undefined
      try {
        await timedQuery(client, connectionId, 'BEGIN', undefined, this.queryTimeout)
        const result = await operation(transaction)
        // Even when the operation caught it: COMMIT must not run after a lost reply.
        if (transaction.poisonedBy) {
          throw transaction.poisonedBy
        }
        if (transaction.open) {
          await timedQuery(client, connectionId, 'COMMIT', undefined, this.queryTimeout)
        }
        recordMeasuredHold(this.holds, transaction)
        this.holds.recordUnavailable(transaction.consumeLockUnavailable())
        this.holds.recordLockTimeout(transaction.consumeLockTimeouts())
        return result
      } catch (error) {
        markRelayDatabaseError(error)
        // No ROLLBACK behind a lost reply: it would queue behind the dead statement. Destroying
        // the client ends the session, and the server drops its locks.
        lostReply = transaction.poisonedBy ?? (isPostgresReadTimeout(error) ? error : undefined)
        if (error instanceof Error && endsPostgresSession(error)) {
          sessionEnded = error
        }
        const open = transaction.open
        // An ended session cannot roll back; the untimed ROLLBACK would only wait on a dead socket.
        if (open && !lostReply && !sessionEnded) {
          await client.query('ROLLBACK').catch(() => undefined)
        }
        this.holds.recordUnavailable(transaction.consumeLockUnavailable())
        this.holds.recordLockTimeout(transaction.consumeLockTimeouts())
        // Once the fused commit has ended the transaction, a retry would apply the work twice.
        if (
          !open ||
          lostReply ||
          !retryablePostgresTransactionError(error) ||
          attempt === POSTGRES_TRANSACTION_ATTEMPTS
        ) {
          if (retryablePostgresTransactionError(error) && options.reportRetries !== false) {
            console.warn(
              JSON.stringify({
                event: 'orca_relay_postgres_transaction_exhausted',
                code: String((error as { code?: unknown }).code),
                attempts: attempt,
                phase: postgresTransactionErrorPhase(error)
              })
            )
          }
          throw error
        }
        if (options.reportRetries !== false) {
          console.warn(
            JSON.stringify({
              event: 'orca_relay_postgres_transaction_retry',
              code: String((error as { code?: unknown }).code),
              attempt,
              phase: postgresTransactionErrorPhase(error)
            })
          )
        }
      } finally {
        this.release(client, lostReply ?? sessionEnded)
      }
      // A PostgreSQL transaction is unusable after an abort, so retry all work
      // on a fresh pooled client with a small full-jitter delay.
      await waitForPostgresRetry()
    }
    throw new Error('postgres_transaction_retry_exhausted')
  }

  async close(): Promise<void> {
    await this.pool.end()
  }

  private async connect(lane?: PostgresPoolLane): Promise<pg.PoolClient> {
    const startedAt = performance.now()
    try {
      const client = await this.pressure.connect(lane)
      this.slowConnections?.track(client)
      return client
    } finally {
      noteStickySlotPoolWait(performance.now() - startedAt)
    }
  }

  // Destroys the client on an error, or when it has turned slow, so the pool dials a fresh one.
  private release(client: pg.PoolClient, error: Error | undefined): void {
    if (error) {
      this.slowConnections?.forget(client)
      client.release(error)
      return
    }
    const slow = this.slowConnections?.shouldRetire(client, this.idOfConnection(client))
    client.release(slow || undefined)
  }

  private idOfConnection(client: pg.PoolClient): number {
    let id = this.connectionIds.get(client)
    if (id === undefined) {
      id = this.nextConnectionId++
      this.connectionIds.set(client, id)
    }
    return id
  }

  consumePoolPressure(): PostgresPoolPressureCounts {
    return this.pressure.consumeCounts()
  }

  peekPoolPressure(): PostgresPoolPressureCounts {
    return this.pressure.peekCounts()
  }

  poolOldestWaitMs(): number {
    return this.pressure.oldestWaitMs()
  }
}
