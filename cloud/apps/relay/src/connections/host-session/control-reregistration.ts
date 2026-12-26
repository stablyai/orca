import { RELAY_CLOSE_CODE } from '@orca-cloud/relay-contract/close-codes'
import { RELAY_HOST_CAPABILITY_IDLE_REGIONAL_REHOME } from '@orca-cloud/relay-contract/control-messages'
import { RELAY_PROTOCOL_LIMITS } from '@orca-cloud/relay-contract/protocol-limits'
import { isRelayDatabaseTransientError } from '../../database/relay-database-transient-error.js'
import { relayHostLogDigest } from '../../observability/relay-host-log-digest.js'
import { inReserveMode } from './cell-reserve-admission.js'
import { releaseActivitySettled } from './deferred-releases.js'
import type { HostCapabilities } from './host-capabilities.js'
import type { HostSession } from './host-session.js'
import { cellLogIdentity, type HostSessionContext } from './host-session-context.js'
import type { HostSessions } from './host-sessions.js'

// A flip back registers memory-admitted controls with at most this share of the pool in
// flight (US 10 -> 3, Asia 16 -> 5), so DB-path hellos and renewals keep the rest.
const REREGISTER_POOL_SHARE = 1 / 3
const REREGISTER_TICK_MS = 100
// A row the ledger has not written yet gets this long; then the control is closed (4409).
const REREGISTER_MAX_ATTEMPTS = 20
// An endless database retry stays visible: one line per this many consecutive stalls.
const REREGISTER_STALL_LOG_EVERY = 20

// The switch-file override never takes the last two connections hellos and renewals need.
function reregisterInFlightLimit(flag: number | undefined, databasePoolMax: number): number {
  if (flag === undefined) {
    return Math.max(1, Math.floor(databasePoolMax * REREGISTER_POOL_SHARE))
  }
  return Math.max(1, Math.min(flag, databasePoolMax - 2))
}

// `attempts` counts refusals from a database that answered; `stalls` paces retries of one that did not.
type ReregistrationEntry = {
  key: string
  generation: number
  attempts: number
  stalls: number
  dueAt: number
}

type ReregistrationPass = {
  queue: ReregistrationEntry[]
  // Sessions already queued, given up on, or done in this pass: the rescan skips them.
  seen: Set<string>
  inFlight: number
  // relay_cells delta not yet written: one write per tick folds every activation's.
  cellDelta: number
  cellWriteInFlight: boolean
  timer: ReturnType<typeof setInterval>
}

// Gives the controls a cell admitted from memory their leases once it leaves reserve mode.
export class ControlReregistration {
  private pass: ReregistrationPass | null = null

  constructor(
    private readonly context: HostSessionContext,
    private readonly sessions: HostSessions,
    private readonly capabilities: HostCapabilities
  ) {}

  // Flip-back leases every memory control without disconnecting it; rescan catches proofs landing after flip. Close 4409 when its row never names this cell.
  start(): number {
    if (this.context.config.role !== 'cell') {
      return 0
    }
    if (this.pass) {
      clearInterval(this.pass.timer)
    }
    this.pass = null
    const pass: ReregistrationPass = {
      queue: [],
      seen: new Set(),
      inFlight: 0,
      cellDelta: 0,
      cellWriteInFlight: false,
      timer: setInterval(() => this.tick(pass), REREGISTER_TICK_MS)
    }
    pass.timer.unref?.()
    const queued = this.queueUnleasedControls(pass)
    this.pass = pass
    console.warn(
      JSON.stringify({
        event: 'orca_relay_cell_reregistration_started',
        ...cellLogIdentity(this.context),
        controls: queued
      })
    )
    return queued
  }

  pending(): number {
    const { pass } = this
    return pass ? pass.queue.length + pass.inFlight + (pass.cellDelta === 0 ? 0 : 1) : 0
  }

  private queueUnleasedControls(pass: ReregistrationPass): number {
    const now = this.context.now()
    let queued = 0
    for (const session of this.sessions.all()) {
      if (session.lease.activityId !== null || session.state === 'closed' || !session.socket) {
        continue
      }
      const seenKey = `${session.key}\u0000${session.generation}`
      if (pass.seen.has(seenKey)) {
        continue
      }
      pass.seen.add(seenKey)
      pass.queue.push({
        key: session.key,
        generation: session.generation,
        attempts: 0,
        stalls: 0,
        dueAt: now
      })
      queued += 1
    }
    return queued
  }

  private tick(pass: ReregistrationPass): void {
    // Back in reserve mode, the remaining controls need no lease again.
    if (inReserveMode(this.context) || this.pass !== pass) {
      clearInterval(pass.timer)
      if (this.pass === pass) {
        this.pass = null
      }
      return
    }
    this.flushCellDelta(pass)
    const now = this.context.now()
    const maxInFlight = reregisterInFlightLimit(
      this.context.reserveAdmission?.reregisterInFlight?.(),
      this.context.config.databasePoolMax
    )
    while (pass.inFlight < maxInFlight) {
      const index = pass.queue.findIndex((entry) => entry.dueAt <= now)
      if (index === -1) {
        break
      }
      const [entry] = pass.queue.splice(index, 1)
      this.reregister(pass, entry!)
    }
    if (pass.queue.length > 0 || pass.inFlight > 0) {
      return
    }
    if (this.queueUnleasedControls(pass) > 0) {
      return
    }
    if (pass.cellDelta !== 0 || pass.cellWriteInFlight) {
      return
    }
    clearInterval(pass.timer)
    this.pass = null
    console.warn(
      JSON.stringify({
        event: 'orca_relay_cell_reregistration_finished',
        ...cellLogIdentity(this.context)
      })
    )
  }

  private flushCellDelta(pass: ReregistrationPass): void {
    if (pass.cellDelta === 0 || pass.cellWriteInFlight) {
      return
    }
    const delta = pass.cellDelta
    pass.cellDelta = 0
    pass.cellWriteInFlight = true
    void this.context.assignments
      .commitCellReservationDelta(this.context.config.cellId, delta)
      .catch(() => {
        // Retried next tick: the leases exist, only the cell's count is behind.
        pass.cellDelta += delta
      })
      .finally(() => {
        pass.cellWriteInFlight = false
      })
  }

  private reregister(pass: ReregistrationPass, entry: ReregistrationEntry): void {
    const { config, assignments, cellIncarnation } = this.context
    const session = this.sessions.at(entry.key)
    if (
      !session ||
      session.state === 'closed' ||
      session.generation !== entry.generation ||
      session.lease.activityId !== null
    ) {
      return
    }
    const identity = session.storeIdentity
    const epoch = session.assignmentEpoch
    pass.inFlight += 1
    void assignments
      .activateControlDeferringCell(identity, {
        cellId: config.cellId,
        assignmentEpoch: epoch,
        generation: session.generation,
        idleRegionalRehome: this.capabilities.has(
          session.socket,
          RELAY_HOST_CAPABILITY_IDLE_REGIONAL_REHOME
        ),
        cellIncarnation
      })
      .then(async ({ activityId, reservationDelta }) => {
        pass.cellDelta += reservationDelta
        // As a database-path join does: an open migration onto this cell sees its host arrive.
        try {
          await assignments.markMigrationTargetRegistered(identity, {
            cellId: config.cellId,
            assignmentEpoch: epoch
          })
        } catch (error) {
          void releaseActivitySettled(this.context, identity, activityId)
          throw error
        }
        return activityId
      })
      .then((activityId) => {
        if (
          !this.sessions.isCurrent(session) ||
          session.state === 'closed' ||
          session.generation !== entry.generation ||
          session.assignmentEpoch !== epoch ||
          inReserveMode(this.context)
        ) {
          // The control moved on while the lease was taken; it must not stay leased.
          void releaseActivitySettled(this.context, identity, activityId)
          return
        }
        session.lease.adopt(activityId)
        session.lease.scheduleRenewal(
          this.context.now() + RELAY_PROTOCOL_LIMITS.controlPingIntervalMs
        )
      })
      .catch((error: unknown) => {
        if (this.pass === pass) {
          this.retryOrGiveUp(pass, entry, session, epoch, error)
        }
      })
      .finally(() => {
        pass.inFlight -= 1
      })
  }

  private retryOrGiveUp(
    pass: ReregistrationPass,
    entry: ReregistrationEntry,
    session: HostSession,
    epoch: number,
    error: unknown
  ): void {
    const socket = session.socket
    const current =
      this.sessions.isCurrent(session) &&
      session.generation === entry.generation &&
      socket?.readyState === socket?.OPEN
    // Retry unanswered DB/transient/23505 races while control stays open; count actual refusals toward give-up, allowing delayed ledger rows without dropping fleet-wide fallback.
    const unanswered =
      isRelayDatabaseTransientError(error) ||
      (error instanceof Error && error.message === 'database_lock_unavailable') ||
      (error as { code?: unknown } | null)?.code === '23505'
    if (unanswered) {
      if (!current) {
        return
      }
      entry.stalls += 1
      if (entry.stalls % REREGISTER_STALL_LOG_EVERY === 0) {
        console.warn(
          JSON.stringify({
            event: 'orca_relay_cell_reregistration_stalled',
            ...cellLogIdentity(this.context),
            relayHostIdDigest: relayHostLogDigest(session.relayHostId),
            stalls: entry.stalls,
            reason: error instanceof Error ? error.message : 'unknown'
          })
        )
      }
      entry.dueAt = this.context.now() + Math.min(5_000, 250 * 2 ** Math.min(entry.stalls, 5))
      pass.queue.push(entry)
      return
    }
    entry.stalls = 0
    entry.attempts += 1
    if (entry.attempts < REREGISTER_MAX_ATTEMPTS) {
      entry.dueAt = this.context.now() + Math.min(5_000, 250 * 2 ** entry.attempts)
      pass.queue.push(entry)
      return
    }
    console.warn(
      JSON.stringify({
        event: 'orca_relay_cell_reregistration_gave_up',
        ...cellLogIdentity(this.context),
        relayHostIdDigest: relayHostLogDigest(session.relayHostId),
        assignmentEpoch: epoch,
        reason: error instanceof Error ? error.message : 'unknown'
      })
    )
    // Its row names another seat: re-assign instead of serving unleased.
    if (current && socket) {
      socket.close(RELAY_CLOSE_CODE.WRONG_CELL, 'control could not re-register')
    }
  }
}
