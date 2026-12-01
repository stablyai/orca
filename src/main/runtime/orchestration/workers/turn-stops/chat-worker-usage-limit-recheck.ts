import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { PASSIVE_USAGE_LIMIT_NOTE_PREFIX } from './chat-worker-error-escalation'
import { isPassiveUsageLimit, readChatWorkerUsageLimit } from './chat-worker-usage-limit-read'
import {
  laterContinue,
  sendUsageLimitStall,
  type UsageLimitStall
} from './chat-worker-usage-limit-stall-report'
import {
  MAX_PROMISES,
  USAGE_LIMIT_STALL_MARGIN_MS,
  USAGE_LIMIT_STALL_STARTUP_DEFER_MS
} from './chat-worker-usage-limit-stall-read'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

const STARTUP_RECHECK_MS = 60_000

export type StallTimer = (run: () => unknown, delayMs: number) => { cancel: () => void }

export type UsageLimitStallDeps = WorkerTurnStopReportDeps & {
  setTimer: StallTimer
  now: () => number
  /** When this process started: a deadline that passed while Orca was down waits out the grace. */
  startedAt: number
}

/** Arms a held worker's deadline, or releases it once the worker resumed or went away. */
export type UsageLimitStallTimers = {
  arm: (dispatchId: string) => void
  reported: (dispatchId: string, facts: Record<string, unknown> | undefined) => void
  release: (dispatchId: string) => void
  retire: (dispatchId: string | null) => void
  recheck?: (sessionId?: string) => void
  rescanLater: () => void
  dispose: () => void
}

export function clearPassiveUsageLimitNote(db: OrchestrationDb, dispatchId: string): void {
  try {
    db.clearWorkerProgressIfPrefix({ dispatchId, prefix: PASSIVE_USAGE_LIMIT_NOTE_PREFIX })
  } catch (error) {
    console.warn('[orchestration] clearing passive usage-limit note failed', dispatchId, error)
  }
}

export type ArmedStall = {
  report: string
  cancel: () => void
  owner: symbol
  sessionId?: string
  passive: boolean
  rechecking?: boolean
  recheckQueued?: boolean
}

/** Watches host-level auto-continue disposition changes only while at least one passive hold is armed. */
export class PassiveUsageLimitDispositionWatch {
  private unwatchHost: (() => void) | undefined
  private unwatchDisposition: (() => void) | undefined

  constructor(private readonly onChange: (sessionId?: string) => void) {}

  sync(armed: ReadonlyMap<string, ArmedStall>): void {
    let active = false
    for (const entry of armed.values()) {
      if (entry.passive) {
        active = true
        break
      }
    }
    if (!active) {
      this.dispose()
      return
    }
    if (this.unwatchHost) {
      return
    }
    const bindHost = () => {
      this.unwatchDisposition?.()
      this.unwatchDisposition =
        getStructuredAgentSessionHost()?.usageLimitContinue.onDispositionChange((id) =>
          this.onChange(id)
        )
    }
    this.unwatchHost = onStructuredAgentSessionHostChanged(bindHost)
    bindHost()
  }

  dispose(): void {
    this.unwatchDisposition?.()
    this.unwatchDisposition = undefined
    this.unwatchHost?.()
    this.unwatchHost = undefined
  }
}

export type PassiveRecheckOutcome =
  | { kind: 'noop' }
  | { kind: 'rescan' }
  | { kind: 'retry-save'; stall: UsageLimitStall }
  | { kind: 'woken' }

/** Re-reads the live auto-continue state for a passive hold and wakes the coordinator at once if it dropped. */
export async function recheckPassiveUsageLimitHold(params: {
  dispatchId: string
  readCurrent: () => UsageLimitStall | null
  deps: WorkerTurnStopReportDeps
}): Promise<PassiveRecheckOutcome> {
  const before = params.readCurrent()
  if (!before?.passive || !before.turn) {
    return { kind: 'noop' }
  }
  const current = await readChatWorkerUsageLimit(before.turn.sessionId, before.turn.turnItemId)
  const stall = params.readCurrent()
  const db = params.deps.getDb()
  if (!stall?.passive || !db) {
    return { kind: 'noop' }
  }
  if (stall.turn?.turnItemId !== before.turn.turnItemId) {
    return { kind: 'rescan' }
  }
  if (isPassiveUsageLimit(current)) {
    return { kind: 'noop' }
  }
  const unconfirmed =
    current === null || (current.continues && current.continuesAt === undefined)
      ? (true as const)
      : undefined
  const outlook = {
    later: undefined,
    remindAt: undefined,
    cancelled: current?.cancelled,
    unconfirmed
  }
  if (!sendUsageLimitStall(db, stall, outlook, params.deps)) {
    return { kind: 'retry-save', stall }
  }
  clearPassiveUsageLimitNote(db, params.dispatchId)
  return { kind: 'woken' }
}

export type DueStallOutcome =
  | { kind: 'done' }
  | { kind: 'reschedule'; at: number; failures: number; stall: UsageLimitStall }
  | { kind: 'retry-save' }
  | { kind: 'sent'; remindAt: number | undefined }

/** Evaluates a due usage-limit stall timer and sends its coordinator reminder when still owed. */
export async function runDueUsageLimitStall(params: {
  dispatchId: string
  failures: number
  now: number
  startedAt: number
  readCurrent: () => UsageLimitStall | null
  deps: WorkerTurnStopReportDeps
}): Promise<DueStallOutcome> {
  const before = params.readCurrent()
  if (!before) {
    return { kind: 'done' }
  }
  if (params.failures === 0 && before.due > params.now) {
    return { kind: 'reschedule', at: before.due, failures: 0, stall: before }
  }
  const current = before.turn
    ? await readChatWorkerUsageLimit(before.turn.sessionId, before.turn.turnItemId)
    : null
  const stall = params.readCurrent()
  const db = params.deps.getDb()
  if (!stall || !db) {
    return { kind: 'done' }
  }
  if (stall.turn?.turnItemId !== before.turn?.turnItemId) {
    return { kind: 'reschedule', at: params.now, failures: params.failures, stall }
  }
  if (
    params.failures > 0 &&
    stall.passive &&
    stall.due > params.now &&
    isPassiveUsageLimit(current)
  ) {
    return { kind: 'reschedule', at: stall.due, failures: 0, stall }
  }
  const later = laterContinue(current, params.now)
  if (
    current?.continues &&
    later === undefined &&
    params.now < params.startedAt + USAGE_LIMIT_STALL_STARTUP_DEFER_MS
  ) {
    return { kind: 'reschedule', at: params.now + STARTUP_RECHECK_MS, failures: 0, stall }
  }
  const remindAt =
    later !== undefined && stall.links < MAX_PROMISES - 1
      ? later + USAGE_LIMIT_STALL_MARGIN_MS
      : undefined
  const unconfirmed =
    current === null || (current.continues && current.continuesAt === undefined)
      ? (true as const)
      : undefined
  const outlook = { later, remindAt, cancelled: current?.cancelled, unconfirmed }
  if (!sendUsageLimitStall(db, stall, outlook, params.deps)) {
    return { kind: 'retry-save' }
  }
  clearPassiveUsageLimitNote(db, params.dispatchId)
  return { kind: 'sent', remindAt }
}
