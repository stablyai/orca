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

/** O(1) index of passive armed holds by session so unrelated status updates visit zero entries. */
export class PassiveUsageLimitIndex {
  private readonly byDispatch = new Map<string, string | undefined>()
  private readonly bySession = new Map<string, Set<string>>()

  get hasPassive(): boolean {
    return this.byDispatch.size > 0
  }

  set(dispatchId: string, sessionId: string | undefined, passive: boolean): void {
    this.delete(dispatchId)
    if (!passive) {
      return
    }
    this.byDispatch.set(dispatchId, sessionId)
    if (sessionId !== undefined) {
      let set = this.bySession.get(sessionId)
      if (!set) {
        set = new Set()
        this.bySession.set(sessionId, set)
      }
      set.add(dispatchId)
    }
  }

  delete(dispatchId: string): void {
    if (!this.byDispatch.has(dispatchId)) {
      return
    }
    const prevSession = this.byDispatch.get(dispatchId)
    this.byDispatch.delete(dispatchId)
    if (prevSession !== undefined) {
      const set = this.bySession.get(prevSession)
      set?.delete(dispatchId)
      if (set?.size === 0) {
        this.bySession.delete(prevSession)
      }
    }
  }

  targets(sessionId?: string): Iterable<string> | undefined {
    if (sessionId === undefined) {
      return this.byDispatch.size > 0 ? this.byDispatch.keys() : undefined
    }
    return this.bySession.get(sessionId)
  }

  clear(): void {
    this.byDispatch.clear()
    this.bySession.clear()
  }
}

/** Watches host-level auto-continue disposition changes only while at least one passive hold is armed. */
export class PassiveUsageLimitDispositionWatch {
  private unwatchHost: (() => void) | undefined
  private unwatchDisposition: (() => void) | undefined

  constructor(private readonly onChange: (sessionId?: string) => void) {}

  sync(active: boolean): void {
    if (!active) {
      this.dispose()
      return
    }
    if (this.unwatchHost) {
      return
    }
    const bindHost = (recheckOnBind: boolean) => {
      this.unwatchDisposition?.()
      const host = getStructuredAgentSessionHost()
      this.unwatchDisposition = host?.usageLimitContinue.onDispositionChange((id) =>
        this.onChange(id)
      )
      if (recheckOnBind && host) {
        this.onChange(undefined)
      }
    }
    this.unwatchHost = onStructuredAgentSessionHostChanged(() => bindHost(true))
    bindHost(false)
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
  if (!getStructuredAgentSessionHost()) {
    return { kind: 'noop' }
  }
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

/** Coalesced async recheck loop for one armed passive hold, preserving ownership and rescanning if the turn shifts. */
export async function runPassiveHoldRecheck(params: {
  dispatchId: string
  report: string
  owner: symbol
  armed: Map<string, ArmedStall>
  read: (dispatchId: string, report: string) => UsageLimitStall | null
  deps: WorkerTurnStopReportDeps
  now: () => number
  onRetrySave: (stall: UsageLimitStall, at: number) => void
  onWoken: () => void
}): Promise<void> {
  const entry = params.armed.get(params.dispatchId)
  if (entry?.owner !== params.owner) {
    return
  }
  entry.rechecking = true
  entry.recheckQueued = false
  try {
    const outcome = await recheckPassiveUsageLimitHold({
      dispatchId: params.dispatchId,
      readCurrent: () =>
        params.armed.get(params.dispatchId)?.owner === params.owner
          ? params.read(params.dispatchId, params.report)
          : null,
      deps: params.deps
    })
    if (outcome.kind === 'rescan') {
      entry.recheckQueued = true
    } else if (outcome.kind === 'retry-save') {
      params.onRetrySave(outcome.stall, params.now() + 60_000)
    } else if (outcome.kind === 'woken') {
      params.onWoken()
    }
  } catch (error) {
    console.warn(
      '[orchestration] rechecking a passive usage-limit hold failed',
      params.dispatchId,
      error
    )
  } finally {
    const current = params.armed.get(params.dispatchId)
    if (current?.owner === params.owner) {
      current.rechecking = false
      if (current.recheckQueued) {
        current.recheckQueued = false
        void runPassiveHoldRecheck(params)
      }
    }
  }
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
