import { performance } from 'node:perf_hooks'
import { integer, text } from '../../assignment/assignment-rows.js'
import type { RelayDatabase } from '../../database/database.js'

// `cellId` null: the reserve-mode set could not be read, so no cell is known to be in db mode.
export class RelayCellInReserveModeError extends Error {
  constructor(readonly cellId: string | null) {
    super(cellId === null ? 'reserve_mode_unknown' : 'cell_in_reserve_mode')
  }
}

// Record reserve before the cell switch, db after control re-registration; per-host sweeps/readers skip reserve and stop while the set is unknown.
const RESERVE_MODE_CACHE_MS = 5_000
const RESERVE_MODE_STALE_MS = 60_000

// Back off failed reserve-set reads using the last good answer or every stalled assign adds another timeout before BEGIN.
const RESERVE_MODE_FAILURE_BACKOFF_MS = 5_000

// A cell refreshes its admit-effective row every 15 s; three missed refreshes and it counts for nothing.
const CELL_ADMIT_EFFECTIVE_FRESH_MS = 45_000
const RESERVE_MODE_FAILURE_LOG_MS = 60_000

export class CellReserveModes {
  private reserveModeRead: {
    cells: ReadonlySet<string>
    admitsDatabase: ReadonlySet<string>
    readAt: number
  } | null = null
  private reserveModeFailureLoggedAt = Number.NEGATIVE_INFINITY
  private reserveModeFailedAt = Number.NEGATIVE_INFINITY
  // One read at a time: concurrent callers share it.
  private reserveModeInFlight: Promise<void> | null = null
  // Bumped by an admit-mode write, so a read begun before it cannot land after it.
  private reserveModeGeneration = 0

  constructor(
    private readonly database: RelayDatabase,
    private readonly now: () => number,
    private readonly requireLiveCells: boolean,
    private readonly heartbeatTtlMs: number
  ) {}

  // The last successful read, however old.
  get lastReadCells(): ReadonlySet<string> | undefined {
    return this.reserveModeRead?.cells
  }

  // Read before BEGIN: failed in-transaction queries (57014) abort it and lead to unretried 25P02. Transactions use cache only; after a minute unreadable returns null so callers treat all cells as possibly reserve.
  async reserveModeCells(
    database: Pick<RelayDatabase, 'query'> = this.database
  ): Promise<ReadonlySet<string> | null> {
    const at = performance.now()
    const cached = this.reserveModeRead
    const answer = (): ReadonlySet<string> | null => {
      const read = this.reserveModeRead
      return read && performance.now() - read.readAt <= RESERVE_MODE_STALE_MS ? read.cells : null
    }
    if (
      database !== this.database ||
      (cached && at - cached.readAt < RESERVE_MODE_CACHE_MS) ||
      at - this.reserveModeFailedAt < RESERVE_MODE_FAILURE_BACKOFF_MS
    ) {
      return answer()
    }
    if (!this.reserveModeInFlight) {
      const read: Promise<void> = this.readReserveModes(database).finally(() => {
        if (this.reserveModeInFlight === read) {
          this.reserveModeInFlight = null
        }
      })
      this.reserveModeInFlight = read
    }
    await this.reserveModeInFlight
    return answer()
  }

  private async readReserveModes(database: Pick<RelayDatabase, 'query'>): Promise<void> {
    const at = performance.now()
    const generation = this.reserveModeGeneration
    try {
      // With each reserve cell, whether its own current process says it admits through the
      // database (a tripped dead-man): the one read the database path may place on it by.
      const rows = await database.query(
        `SELECT m.cell_id, e.cell_id AS admits_database
         FROM relay_cell_admit_modes m
         LEFT JOIN relay_cell_admit_effective e
           ON e.cell_id = m.cell_id
          AND e.mode = 'db'
          AND e.updated_at > ?
          AND e.cell_incarnation =
            (SELECT r.cell_incarnation FROM relay_cell_runtime r WHERE r.cell_id = m.cell_id)
         WHERE m.admit_mode <> 'db'`,
        [this.now() - CELL_ADMIT_EFFECTIVE_FRESH_MS]
      )
      if (generation !== this.reserveModeGeneration) {
        return
      }
      this.reserveModeRead = {
        cells: new Set(rows.map((row) => text(row, 'cell_id'))),
        admitsDatabase: new Set(
          rows.filter((row) => row.admits_database != null).map((row) => text(row, 'cell_id'))
        ),
        readAt: at
      }
    } catch (error) {
      // A read begun before an admit-mode write says nothing about the table after it.
      if (generation === this.reserveModeGeneration) {
        this.reserveModeFailedAt = performance.now()
      }
      // Keep the last read until it is stale. Logged at most once a minute: while it fails,
      // sweeps soon stop and admin operations are refused, so the cause must be on the record.
      if (at - this.reserveModeFailureLoggedAt >= RESERVE_MODE_FAILURE_LOG_MS) {
        this.reserveModeFailureLoggedAt = at
        console.warn(
          JSON.stringify({
            event: 'orca_relay_reserve_mode_read_failed',
            reason: error instanceof Error ? error.message : 'unknown',
            lastReadAgeMs: this.reserveModeRead
              ? Math.round(at - this.reserveModeRead.readAt)
              : null
          })
        )
      }
    }
  }

  // Only from a recent read: a cell re-armed since may be booking from memory again.
  reserveCellAdmitsDatabase(cellId: string): boolean {
    const read = this.reserveModeRead
    return (
      read !== null &&
      performance.now() - read.readAt <= 2 * RESERVE_MODE_CACHE_MS &&
      read.admitsDatabase.has(cellId)
    )
  }

  // Written by the cell itself, best-effort, on every change of its raw mode and every 15 s.
  async recordCellAdmitEffective(input: {
    cellId: string
    cellIncarnation: string
    mode: 'db' | 'reserve'
  }): Promise<void> {
    await this.database.query(
      `INSERT INTO relay_cell_admit_effective (cell_id, cell_incarnation, mode, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (cell_id) DO UPDATE SET
         cell_incarnation = excluded.cell_incarnation,
         mode = excluded.mode,
         updated_at = excluded.updated_at`,
      [input.cellId, input.cellIncarnation, input.mode, this.now()]
    )
  }

  // Break glass flips only a cell that has stopped heartbeating, ready or not.
  async cellHeartbeatFresh(cellId: string): Promise<boolean> {
    return await this.heartbeatFresh(this.database, cellId, this.now())
  }

  private async heartbeatFresh(
    database: Pick<RelayDatabase, 'query'>,
    cellId: string,
    now: number
  ): Promise<boolean> {
    const rows = await database.query(
      `SELECT cell_id FROM relay_cell_runtime WHERE cell_id = ? AND last_heartbeat_at > ?`,
      [cellId, now - this.heartbeatTtlMs]
    )
    return rows.length === 1
  }

  // Heartbeating reserve cells retain in-memory hosts even when DB brownouts clear ready; use break-glass liveness to avoid duplicate placement.
  async liveReserveCell(cellId: string, database: RelayDatabase, now: number): Promise<boolean> {
    if (!(await this.mayBeReserveCell(cellId, database))) {
      return false
    }
    return !this.requireLiveCells || (await this.heartbeatFresh(database, cellId, now))
  }

  // A stale set beats none: an unreadable table for a minute must not pin every host. Only a
  // store that has never read the set treats every cell as possibly reserve.
  async mayBeReserveCell(
    cellId: string,
    database: Pick<RelayDatabase, 'query'> = this.database
  ): Promise<boolean> {
    const cells = (await this.reserveModeCells(database)) ?? this.reserveModeRead?.cells ?? null
    return cells === null || cells.has(cellId)
  }

  // Ops on a reserve cell would act on rows its hosts no longer keep; unknown refuses too.
  async refuseReserveCell(
    cellId: string,
    database: Pick<RelayDatabase, 'query'> = this.database
  ): Promise<void> {
    const cells = await this.reserveModeCells(database)
    if (cells === null) {
      throw new RelayCellInReserveModeError(null)
    }
    if (cells.has(cellId)) {
      throw new RelayCellInReserveModeError(cellId)
    }
  }

  async cellAdmitMode(
    cellId: string
  ): Promise<{ admitMode: 'db' | 'reserve'; updatedAt: number | null }> {
    const row = (
      await this.database.query(
        `SELECT admit_mode, updated_at FROM relay_cell_admit_modes WHERE cell_id = ?`,
        [cellId]
      )
    )[0]
    return row
      ? {
          admitMode: text(row, 'admit_mode') === 'reserve' ? 'reserve' : 'db',
          updatedAt: integer(row, 'updated_at')
        }
      : { admitMode: 'db', updatedAt: null }
  }

  // Reserve is refused while anything that moves this cell's rows is open: those flows read
  // and write per-host rows a reserve cell no longer keeps.
  async setCellAdmitMode(cellId: string, admitMode: 'db' | 'reserve'): Promise<void> {
    const now = this.now()
    await this.database.transaction(async (transaction) => {
      if (admitMode === 'reserve') {
        // One locked read per table: Postgres refuses FOR UPDATE on a UNION.
        const openFlows: [string, string, unknown[]][] = [
          [
            'migration',
            `SELECT user_id FROM relay_assignment_migrations
             WHERE (source_cell_id = ? OR target_cell_id = ?)
               AND completed_at IS NULL AND aborted_at IS NULL LIMIT 1`,
            [cellId, cellId]
          ],
          [
            'rehome',
            `SELECT attempt_id FROM relay_region_rehome_attempts
             WHERE (source_cell_id = ? OR target_cell_id = ?)
               AND completed_at IS NULL AND aborted_at IS NULL LIMIT 1`,
            [cellId, cellId]
          ],
          [
            'drain',
            `SELECT attempt_id FROM relay_cell_drain_attempt_states
             WHERE cell_id = ? AND state <> 'proven-not-delivered'
               AND cell_incarnation = (SELECT cell_incarnation FROM relay_cell_runtime WHERE cell_id = ?)
             LIMIT 1`,
            [cellId, cellId]
          ]
        ]
        for (const [kind, sql, params] of openFlows) {
          if ((await transaction.queryLocked(sql, params))[0]) {
            throw new Error(`cell_has_open_${kind}`)
          }
        }
      }
      await transaction.query(
        `INSERT INTO relay_cell_admit_modes (cell_id, admit_mode, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (cell_id) DO UPDATE SET admit_mode = excluded.admit_mode, updated_at = excluded.updated_at`,
        [cellId, admitMode, now]
      )
    })
    this.reserveModeRead = null
    this.reserveModeFailedAt = Number.NEGATIVE_INFINITY
    this.reserveModeGeneration += 1
    // The next caller reads afresh rather than joining a read from before this write.
    this.reserveModeInFlight = null
  }
}
