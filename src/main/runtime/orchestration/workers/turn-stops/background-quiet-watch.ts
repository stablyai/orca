import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentBackgroundWait } from '../../../../../shared/agent-status/lifecycle/agent-background-wait'
import { awakeNow } from '../../../../power/awake-clock'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { reportWorkerModelWait, WORKER_QUIET_TOOL_WAIT_MS } from './worker-model-wait-report'
import type { WorkerTurnStopDispatch, WorkerTurnStopReportDeps } from './worker-turn-stop-report'

type QuietWorker = { db: OrchestrationDb; target: WorkerTurnStopDispatch; from: string }

type QuietWatchDeps = WorkerTurnStopReportDeps & {
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  now?: () => number
}

export class BackgroundQuietWatch {
  private readonly timers = new Map<string, { since: number; cancel: () => void }>()
  private readonly stalls = new Map<string, Set<() => void>>()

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
    const startedAt = (this.deps.now ?? awakeNow)()
    const arm = (): void => {
      const timer = this.deps.setTimer(
        () => {
          if (this.waitingSince.get(paneKey) !== since) {
            return
          }
          const waited = (this.deps.now ?? awakeNow)() - startedAt
          if (waited < WORKER_QUIET_TOOL_WAIT_MS) {
            return arm()
          }
          const row = this.deps.readHookRow(paneKey)
          if (!row || agentBackgroundWait(row)?.since !== since) {
            return
          }
          for (const worker of this.workersOf(paneKey, row)) {
            reportWorkerModelWait(
              worker.db,
              worker.target,
              {
                from: worker.from,
                kind: 'tool-quiet',
                stretchKey: `background:${since}`,
                waitedMs: waited,
                ...(commands[0] ? { toolName: commands[0] } : {}),
                onStallRecorded: (clear) => this.record(paneKey, clear)
              },
              this.deps
            )
          }
        },
        Math.max(0, WORKER_QUIET_TOOL_WAIT_MS - ((this.deps.now ?? awakeNow)() - startedAt))
      )
      this.timers.set(paneKey, { since, cancel: timer.cancel })
    }
    arm()
  }

  clear(paneKey: string): void {
    this.timers.get(paneKey)?.cancel()
    this.timers.delete(paneKey)
    for (const clear of this.stalls.get(paneKey) ?? []) {
      clear()
    }
    this.stalls.delete(paneKey)
  }

  private record(paneKey: string, clear: () => void): void {
    const stalls = this.stalls.get(paneKey) ?? new Set<() => void>()
    stalls.add(clear)
    this.stalls.set(paneKey, stalls)
  }
}
