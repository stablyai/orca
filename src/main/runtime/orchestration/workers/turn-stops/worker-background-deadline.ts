import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentBackgroundWait } from '../../../../../shared/agent-status/lifecycle/agent-background-wait'
import {
  MAX_TIMER_DELAY_MS,
  SilenceSleepTracker,
  type SilenceSleepSubscription
} from './worker-command-deadline-policy'
import {
  evaluateCommandDeadline,
  resolveCommandDeadlineBatch,
  type CommandDeadlineOutcome
} from './worker-command-deadline-owner'
import {
  backgroundWorkerReadyState,
  classifyEndedBackgroundWait,
  isBackgroundWorkerHeld,
  readStoredBackgroundWords,
  sharesBackgroundCommand,
  type BackgroundDeadlineWorker
} from './worker-background-deadline-state'
import { workerTurnStopDispatchId, type WorkerTurnStopReportDeps } from './worker-turn-stop-report'

const HOLD_RECHECK_MS = 5 * 60_000

export type WorkerBackgroundDeadlinesDeps = WorkerTurnStopReportDeps & {
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  workersOf: (paneKey: string, row: AgentStatusIpcPayload | null) => BackgroundDeadlineWorker[]
}

type ArmedWait = {
  since: number
  originSince: number
  commands: string[]
  timeoutMs?: number
  agent?: string
  sleptAtStart: number
  firstDeadline?: { at: number; sleptAt: number }
  cancel?: () => void
}

type PriorWaitLineage = {
  originSince: number
  commands: readonly string[]
  timeoutMs?: number
  firstDeadline?: { at: number; sleptAt: number }
}

/** Ended-turn background-wait deadline scheduler sharing `classifyWorkerWait`, `SilenceSleepTracker`,
 *  and `evaluateCommandDeadline` with open-turn waits. */
export class WorkerBackgroundDeadlines {
  private readonly waits = new Map<string, ArmedWait>()
  private readonly lineage = new Map<string, PriorWaitLineage>()
  private readonly sleepTracker: SilenceSleepTracker

  constructor(
    private readonly deps: WorkerBackgroundDeadlinesDeps,
    private readonly now: () => number = Date.now,
    subscribePower?: SilenceSleepSubscription
  ) {
    this.sleepTracker = new SilenceSleepTracker(
      this.now,
      () => this.rescheduleAll(),
      subscribePower
    )
  }

  /** Arms (or restores after restart) a deadline for an ended-turn background wait. Returns the
   *  origin timestamp anchoring this wait's lineage so callers can persist it in `worker_presence`. */
  arm(
    paneKey: string,
    wait: { since: number; originSince?: number; commands: readonly string[]; timeoutMs?: number },
    agent?: string
  ): number {
    const existing = this.waits.get(paneKey)
    if (existing && existing.since === wait.since) {
      existing.commands = [...wait.commands]
      if (wait.timeoutMs !== undefined) {
        existing.timeoutMs = wait.timeoutMs
      }
      if (agent !== undefined) {
        existing.agent = agent
      }
      return existing.originSince
    }
    this.cancel(paneKey)
    const prior = this.lineage.get(paneKey)
    this.lineage.delete(paneKey)
    const continued =
      prior && sharesBackgroundCommand(prior.commands, wait.commands) ? prior : undefined
    const originSince = wait.originSince ?? continued?.originSince ?? wait.since
    const timeoutMs = wait.timeoutMs ?? continued?.timeoutMs
    const classification = classifyEndedBackgroundWait(originSince, wait.commands, timeoutMs, agent)
    if (classification.kind !== 'command') {
      return originSince
    }
    this.sleepTracker.activate()
    const entry: ArmedWait = {
      since: wait.since,
      originSince,
      commands: [...wait.commands],
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      agent,
      sleptAtStart: this.sleepTracker.sleptMs(this.now()),
      ...(continued?.firstDeadline ? { firstDeadline: continued.firstDeadline } : {})
    }
    this.waits.set(paneKey, entry)
    this.schedule(paneKey, entry, classification.deadlineMs)
    return originSince
  }

  /** Retains wait lineage across a worker check-in turn while the same background command stays running. */
  suspendForLeadTurn(paneKey: string): void {
    const existing = this.waits.get(paneKey)
    if (existing) {
      this.lineage.set(paneKey, {
        originSince: existing.originSince,
        commands: existing.commands,
        timeoutMs: existing.timeoutMs,
        firstDeadline: existing.firstDeadline
      })
    }
    this.cancel(paneKey)
  }

  clear(paneKey: string): void {
    this.lineage.delete(paneKey)
    this.cancel(paneKey)
  }

  cancel(paneKey: string): void {
    const existing = this.waits.get(paneKey)
    if (!existing) {
      return
    }
    existing.cancel?.()
    this.waits.delete(paneKey)
    if (this.waits.size === 0) {
      this.sleepTracker.deactivate()
    }
  }

  dispose(): void {
    for (const paneKey of this.waits.keys()) {
      this.cancel(paneKey)
    }
    this.lineage.clear()
    this.sleepTracker.deactivate()
  }

  private awakeElapsed(entry: ArmedWait, now = this.now()): number {
    const slept = Math.max(0, this.sleepTracker.sleptMs(now) - entry.sleptAtStart)
    return Math.max(0, now - entry.originSince - slept)
  }

  private remainingMs(entry: ArmedWait, deadlineMs: number, now = this.now()): number {
    if (entry.firstDeadline) {
      const sleptSince = Math.max(0, this.sleepTracker.sleptMs(now) - entry.firstDeadline.sleptAt)
      const awakeSince = Math.max(0, now - entry.firstDeadline.at - sleptSince)
      return Math.max(0, deadlineMs - awakeSince)
    }
    return Math.max(0, deadlineMs - this.awakeElapsed(entry, now))
  }

  private rescheduleAll(): void {
    for (const [paneKey, entry] of this.waits) {
      const classification = classifyEndedBackgroundWait(
        entry.originSince,
        entry.commands,
        entry.timeoutMs,
        entry.agent
      )
      if (classification.kind === 'command') {
        this.schedule(paneKey, entry, classification.deadlineMs)
      }
    }
  }

  private schedule(
    paneKey: string,
    entry: ArmedWait,
    deadlineMs: number,
    delayOverride?: number
  ): void {
    entry.cancel?.()
    entry.cancel = undefined
    if (this.sleepTracker.isSuspended()) {
      return
    }
    const delay = Math.min(
      MAX_TIMER_DELAY_MS,
      Math.max(0, delayOverride ?? this.remainingMs(entry, deadlineMs))
    )
    const timer = this.deps.setTimer(() => {
      entry.cancel = undefined
      this.fire(paneKey, entry)
    }, delay)
    entry.cancel = timer.cancel
  }

  private fire(paneKey: string, entry: ArmedWait): void {
    if (this.waits.get(paneKey) !== entry || this.sleepTracker.isSuspended()) {
      return
    }
    try {
      const row = this.deps.readHookRow(paneKey)
      const wait = row ? agentBackgroundWait(row) : null
      if (!row || !wait || wait.since !== entry.since) {
        this.cancel(paneKey)
        return
      }
      const classification = classifyEndedBackgroundWait(
        entry.originSince,
        wait.commands,
        entry.timeoutMs,
        row.agentType ?? entry.agent
      )
      if (classification.kind !== 'command') {
        this.cancel(paneKey)
        return
      }
      const now = this.now()
      const remaining = this.remainingMs(entry, classification.deadlineMs, now)
      if (remaining > 0) {
        this.schedule(paneKey, entry, classification.deadlineMs, remaining)
        return
      }
      const sleptNow = this.sleepTracker.sleptMs(now)
      const awakeElapsedMs = this.awakeElapsed(entry, now)
      let anyHeld = false
      const results: (CommandDeadlineOutcome | Promise<CommandDeadlineOutcome>)[] = []
      for (const worker of this.deps.workersOf(paneKey, row)) {
        const dispatchId = workerTurnStopDispatchId(worker.target)
        const state = backgroundWorkerReadyState(worker, dispatchId)
        if (
          state === 'held' ||
          (state === 'ready' && isBackgroundWorkerHeld(worker, dispatchId, this.deps))
        ) {
          anyHeld = true
          continue
        }
        if (state === 'skip') {
          continue
        }
        const liveOutput =
          row.lastAssistantMessage && !row.lastAssistantMessageIsToolOutput
            ? row.lastAssistantMessage
            : undefined
        results.push(
          evaluateCommandDeadline({
            db: worker.db,
            target: worker.target,
            from: worker.from,
            waitKey: classification.waitKey,
            turn: 'ended',
            commands: wait.commands,
            waitStartedAt: entry.originSince,
            deadlineMs: classification.deadlineMs,
            awakeElapsedMs,
            sleptNowMs: sleptNow,
            firstDeadline: entry.firstDeadline,
            now,
            lastOutput: liveOutput ?? readStoredBackgroundWords(worker.db, dispatchId),
            reportMissingOutput: true,
            isStillValid: () => {
              const live = this.deps.readHookRow(paneKey)
              return (
                this.waits.get(paneKey) === entry &&
                live !== null &&
                Boolean(agentBackgroundWait(live))
              )
            },
            deps: this.deps
          })
        )
      }
      resolveCommandDeadlineBatch(
        results,
        ({ minRemainingMs, firstDeadline }) => {
          if (this.waits.get(paneKey) !== entry) {
            return
          }
          if (firstDeadline) {
            entry.firstDeadline = firstDeadline
          }
          if (minRemainingMs !== undefined) {
            this.schedule(paneKey, entry, classification.deadlineMs, minRemainingMs)
          } else if (anyHeld) {
            this.schedule(paneKey, entry, classification.deadlineMs, HOLD_RECHECK_MS)
          } else {
            this.cancel(paneKey)
          }
        },
        (error) => {
          console.warn(
            '[orchestration] evaluating background command deadline failed',
            paneKey,
            error
          )
          this.cancel(paneKey)
        }
      )
    } catch (error) {
      console.warn('[orchestration] evaluating background command deadline failed', paneKey, error)
      this.cancel(paneKey)
    }
  }
}
