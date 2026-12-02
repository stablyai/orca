import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentBackgroundWait } from '../../../../../shared/agent-status/lifecycle/agent-background-wait'
import { holdHostSleepWatch, hostSleptSince, markHostSleep } from '../../../../power/host-sleep-gap'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { reportWorkerModelWait, WORKER_QUIET_TOOL_WAIT_MS } from './worker-model-wait-report'
import {
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

type QuietWorker = { db: OrchestrationDb; target: WorkerTurnStopDispatch; from: string }

type QuietWatchDeps = WorkerTurnStopReportDeps & {
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  now?: () => number
}

export class BackgroundQuietWatch {
  private readonly timers = new Map<
    string,
    { since: number; cancel: () => void; release: () => void }
  >()
  private readonly stalls = new Map<string, Map<string, () => void>>()

  constructor(
    private readonly deps: QuietWatchDeps,
    private readonly workersOf: (
      paneKey: string,
      row: AgentStatusIpcPayload | null
    ) => QuietWorker[],
    private readonly waitingSince: ReadonlyMap<string, number>
  ) {}

  arm(paneKey: string, since: number, commands: string[]): void {
    if (this.timers.get(paneKey)?.since === since) {
      return
    }
    this.clear(paneKey)
    const now = this.deps.now ?? Date.now
    let quietFrom = now()
    const reported = new Set<string>()
    const arm = (delayMs: number): void => {
      const mark = markHostSleep(delayMs, now())
      const timer = this.deps.setTimer(() => {
        if (this.timers.get(paneKey) !== entry) {
          return
        }
        if (this.waitingSince.get(paneKey) !== since) {
          return this.clear(paneKey)
        }
        // A host sleep is no tool silence: the stopwatch starts over from the wake.
        if (hostSleptSince(mark, now())) {
          quietFrom = now()
          return arm(WORKER_QUIET_TOOL_WAIT_MS)
        }
        const waited = now() - quietFrom
        if (waited < WORKER_QUIET_TOOL_WAIT_MS) {
          return arm(WORKER_QUIET_TOOL_WAIT_MS - waited)
        }
        const row = this.deps.readHookRow(paneKey)
        if (!row || agentBackgroundWait(row)?.since !== since) {
          return this.clear(paneKey)
        }
        let retry = false
        for (const worker of this.workersOf(paneKey, row)) {
          const dispatchId = workerTurnStopDispatchId(worker.target)
          if (reported.has(dispatchId)) {
            continue
          }
          let failed = false
          const sent = reportWorkerModelWait(
            worker.db,
            worker.target,
            {
              from: worker.from,
              kind: 'tool-quiet',
              stretchKey: `background:${since}`,
              waitedMs: waited,
              ...(commands[0] ? { toolName: commands[0] } : {}),
              onStallRecorded: (clear) => this.record(paneKey, dispatchId, clear),
              onDeliveryFailure: () => {
                failed = true
              }
            },
            this.deps
          )
          if (sent) {
            reported.add(dispatchId)
          }
          retry ||= failed && !sent
        }
        if (retry) {
          return arm(WORKER_QUIET_TOOL_WAIT_MS)
        }
        // Told once per wait: nothing is timed for it any more.
        entry.release()
      }, delayMs)
      entry.cancel = timer.cancel
    }
    const entry = { since, cancel: () => {}, release: holdHostSleepWatch() }
    this.timers.set(paneKey, entry)
    arm(WORKER_QUIET_TOOL_WAIT_MS)
  }

  clear(paneKey: string): void {
    const entry = this.timers.get(paneKey)
    entry?.cancel()
    entry?.release()
    this.timers.delete(paneKey)
    for (const clear of this.stalls.get(paneKey)?.values() ?? []) {
      clear()
    }
    this.stalls.delete(paneKey)
  }

  private record(paneKey: string, dispatchId: string, clear: () => void): void {
    const stalls = this.stalls.get(paneKey) ?? new Map<string, () => void>()
    stalls.set(dispatchId, clear)
    this.stalls.set(paneKey, stalls)
  }
}
