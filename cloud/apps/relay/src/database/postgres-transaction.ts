import { performance } from 'node:perf_hooks'
import type pg from 'pg'
import type { CellLockHoldSite } from './cell-inventory-hold-samples.js'
import type {
  RelayDatabase,
  RelayLockOptions,
  RelayTransactionOptions,
  SqlRow
} from './database.js'
import type { MeasuredHold } from './measured-lock-hold.js'
import { type PostgresQueryTimeout, timedQuery } from './postgres-timed-query.js'
import { POSTGRES_LOCK_TIMEOUT_MS } from './postgres-timeouts.js'
import { isPostgresReadTimeout, markRelayDatabaseError } from './relay-database-rejection-fence.js'
import {
  inlinePostgresParameters,
  lockedStatement,
  postgresSql,
  returnsRows,
  setLocalLockTimeout
} from './sql-statements.js'

const POSTGRES_TRANSACTION_PHASES = [
  ['relay_region_rehome_', 'regional-rehome'],
  ['relay_assignment_activity_leases', 'activity-lease'],
  ['relay_assignment_migration', 'migration'],
  ['relay_post_drain_migration_pins', 'migration'],
  ['relay_cell_connection_runtime', 'cell-runtime'],
  ['relay_cell_connection_snapshots', 'cell-runtime'],
  ['relay_cell_runtime', 'cell-runtime'],
  ['relay_cell_drain_', 'cell-operation'],
  ['relay_cell_fence', 'cell-operation'],
  ['relay_cell_committed_fences', 'cell-operation'],
  ['relay_cell_legacy_fence_adoptions', 'cell-operation'],
  ['relay_admission_selector', 'admission'],
  ['relay_cell_admission', 'admission'],
  ['relay_control_connection_reservations', 'connection'],
  ['relay_connection_bases', 'connection'],
  ['relay_direct_authorizations', 'connection'],
  ['relay_confirm_results', 'connection'],
  ['relay_assignment_region_preferences', 'assignment'],
  ['relay_assignments', 'assignment'],
  ['relay_cell_', 'cell-inventory'],
  ['relay_cells', 'cell-inventory'],
  ['relay_invites', 'credential'],
  ['relay_devices', 'credential'],
  ['relay_install_results', 'credential'],
  ['relay_rate_windows', 'rate-limit'],
  ['relay_audit_events', 'audit']
] as const

const postgresTransactionPhaseByError = new WeakMap<object, string>()

function postgresTransactionPhase(sql: string): string {
  const normalized = sql.toLowerCase()
  return POSTGRES_TRANSACTION_PHASES.find(([table]) => normalized.includes(table))?.[1] ?? 'other'
}

function rememberPostgresTransactionPhase(error: unknown, sql: string): void {
  if (typeof error === 'object' && error !== null) {
    postgresTransactionPhaseByError.set(error, postgresTransactionPhase(sql))
  }
}

export function postgresTransactionErrorPhase(error: unknown): string {
  return typeof error === 'object' && error !== null
    ? (postgresTransactionPhaseByError.get(error) ?? 'transaction')
    : 'transaction'
}

export class PostgresTransaction implements RelayDatabase {
  readonly dialect = 'postgres' as const
  private held: { fromMs: number; site: CellLockHoldSite } | undefined
  private lockUnavailable = 0
  private lockTimeouts = 0
  private state: 'open' | 'committed' | 'rolled-back' = 'open'
  // Lost replies leave pg’s active query running; queued COMMIT could commit caller-failed work, so poison and destroy this connection.
  private lostReply: Error | undefined

  constructor(
    protected readonly client: pg.PoolClient,
    private readonly connectionId: number,
    private readonly queryTimeout?: PostgresQueryTimeout
  ) {}

  get poisonedBy(): Error | undefined {
    return this.lostReply
  }

  private failIfPoisoned(): void {
    if (this.lostReply) {
      throw this.lostReply
    }
  }

  private noteFailure(error: unknown): void {
    markRelayDatabaseError(error)
    if (isPostgresReadTimeout(error)) {
      this.lostReply ??= error
    }
  }

  get open(): boolean {
    return this.state === 'open'
  }

  async commitWithFinal(sql: string, params: unknown[] = []): Promise<boolean> {
    this.assertNotCommitted()
    this.failIfPoisoned()
    // Zero rows divides by zero, so the message stops before COMMIT exactly when the write missed.
    const message =
      `WITH final_write AS (${inlinePostgresParameters(sql, params, this.client)}) ` +
      'SELECT 1 / (SELECT count(*)::int FROM final_write); COMMIT'
    try {
      await timedQuery(this.client, this.connectionId, message, undefined, this.queryTimeout)
    } catch (error) {
      // Simple query stops on first error, before COMMIT; retry server errors normally, but never unknown outcomes after connection loss.
      this.noteFailure(error)
      if (String((error as { code?: unknown }).code) !== '22012') {
        rememberPostgresTransactionPhase(error, sql)
        throw error
      }
      await this.client.query('ROLLBACK').catch((rollbackError: unknown) => {
        this.noteFailure(rollbackError)
        throw rollbackError
      })
      this.state = 'rolled-back'
      return false
    }
    this.state = 'committed'
    return true
  }

  private assertNotCommitted(): void {
    // A later statement would run in autocommit, outside the work it belongs to.
    if (this.state === 'committed') {
      throw new Error('postgres_transaction_already_committed')
    }
  }

  consumeHold(): MeasuredHold | undefined {
    if (this.held === undefined) {
      return undefined
    }
    const hold = { holdMs: performance.now() - this.held.fromMs, site: this.held.site }
    this.held = undefined
    return hold
  }

  // Drain metrics on rollback too or contended 55P03 attempts disappear from counts.
  consumeLockUnavailable(): number {
    const count = this.lockUnavailable
    this.lockUnavailable = 0
    return count
  }

  consumeLockTimeouts(): number {
    const count = this.lockTimeouts
    this.lockTimeouts = 0
    return count
  }

  async query(sql: string, params: unknown[] = []): Promise<SqlRow[]> {
    this.assertNotCommitted()
    this.failIfPoisoned()
    try {
      const result = await timedQuery(
        this.client,
        this.connectionId,
        postgresSql(sql),
        params,
        this.queryTimeout
      )
      return returnsRows(sql) ? (result.rows as SqlRow[]) : [{ changes: result.rowCount ?? 0 }]
    } catch (error) {
      this.noteFailure(error)
      rememberPostgresTransactionPhase(error, sql)
      throw error
    }
  }

  async queryLocked(
    sql: string,
    params: unknown[] = [],
    options: RelayLockOptions = {}
  ): Promise<SqlRow[]> {
    // Restore SET LOCAL after lock or later statements inherit the bound and misattribute 55P03s.
    const bounded = options.lockTimeoutMs !== undefined && !options.failIfUnavailable
    try {
      // A blocked waiter holds its pooled client for the whole lock_timeout, so
      // hot tiny-table locks bound their own wait well under the pool default.
      if (bounded) {
        await this.query(setLocalLockTimeout(options.lockTimeoutMs!))
      }
      const rows = await this.query(lockedStatement(sql, options), params)
      if (options.measureHoldMs && this.held === undefined) {
        this.held = { fromMs: performance.now(), site: options.holdSite ?? 'inventory' }
      }
      return rows
    } catch (error) {
      if (options.failIfUnavailable && String((error as { code?: unknown }).code) === '55P03') {
        if (options.measureHoldMs) {
          this.lockUnavailable += 1
        }
        throw new Error('database_lock_unavailable')
      }
      // A bounded wait that expires raises the same 55P03 without NOWAIT. This is
      // the request path, so it is counted apart from by-design sweep deferrals.
      if (
        bounded &&
        options.measureHoldMs &&
        String((error as { code?: unknown }).code) === '55P03'
      ) {
        this.lockTimeouts += 1
      }
      throw error
    } finally {
      // Restore on the error path too: the transaction may still be retried or
      // continue with unrelated locks after a caught lock failure.
      if (bounded) {
        await this.query(setLocalLockTimeout(POSTGRES_LOCK_TIMEOUT_MS)).catch(() => undefined)
      }
    }
  }

  async transaction<T>(
    operation: (transaction: RelayDatabase) => Promise<T>,
    _options: RelayTransactionOptions = {}
  ): Promise<T> {
    return await operation(this)
  }

  async close(): Promise<void> {}
}
