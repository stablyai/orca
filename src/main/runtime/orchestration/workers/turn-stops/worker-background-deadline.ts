import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentBackgroundWait } from '../../../../../shared/agent-status/lifecycle/agent-background-wait'
import {
  classifyCommandWait,
  evaluateCommandDeadline,
  WORKER_COMMAND_WAIT_MS,
  type DeadlineWorkerTarget
} from './worker-command-deadline'
import { observeWorker } from './worker-presence-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export function recordBackgroundWaitRest(
  workers: readonly DeadlineWorkerTarget[],
  paneKey: string,
  row: AgentStatusIpcPayload | null,
  wait: { since: number; commands: string[] },
  deps: WorkerTurnStopReportDeps
): void {
  const fence = `background:${wait.since}`
  const rest = {
    reason: 'background-wait' as const,
    backgroundWait: { ...wait, paneKey, ...(row?.structuredHost && { chat: true as const }) },
    lastOutput: row?.lastAssistantMessage,
    turnStartedAt: row?.turnStartedAt
  }
  for (const worker of workers) {
    observeWorker(
      worker.db,
      worker.target,
      {
        presence: 'at-rest',
        fence,
        legacyStopKey: `${paneKey}:${fence}`,
        rest: { from: worker.from, ...rest }
      },
      deps
    )
  }
}

export type WorkerBackgroundDeadlinesDeps = WorkerTurnStopReportDeps & {
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  workersOf: (paneKey: string, row: AgentStatusIpcPayload | null) => DeadlineWorkerTarget[]
}

type ArmedWait = {
  since: number
  commands: string[]
  lastWakeAt?: number
  evaluating: boolean
  cancel?: () => void
}

export class WorkerBackgroundDeadlines {
  private readonly waits = new Map<string, ArmedWait>()

  constructor(
    private readonly deps: WorkerBackgroundDeadlinesDeps,
    private readonly now: () => number = Date.now
  ) {}

  arm(
    paneKey: string,
    wait: { since: number; commands: readonly string[] },
    sessionId?: string | null
  ): void {
    const current = this.waits.get(paneKey)
    if (current?.since === wait.since) {
      return
    }
    this.clear(paneKey)
    const commands = classifyCommandWait(wait.commands.map((command) => ({ command })))
    if (!commands) {
      return
    }
    const entry: ArmedWait = { since: wait.since, commands, evaluating: false }
    this.waits.set(paneKey, entry)
    if (sessionId && this.deps.readChatBackgroundTasks) {
      // Wait for the journal isDaemon read before scheduling so a restart past 55 min never wakes a daemon.
      void this.refineAndSchedule(paneKey, sessionId, entry)
    } else {
      this.schedule(paneKey, entry)
    }
  }

  clear(paneKey: string): void {
    this.waits.get(paneKey)?.cancel?.()
    this.waits.delete(paneKey)
  }

  private async refineAndSchedule(paneKey: string, sessionId: string, entry: ArmedWait) {
    const tasks = await this.deps.readChatBackgroundTasks?.(sessionId).catch(() => undefined)
    if (this.waits.get(paneKey) !== entry) {
      return
    }
    const row = this.deps.readHookRow(paneKey)
    if (!row || agentBackgroundWait(row)?.since !== entry.since) {
      this.clear(paneKey)
      return
    }
    if (tasks?.length) {
      const commands = classifyCommandWait(tasks)
      if (!commands) {
        this.clear(paneKey)
        return
      }
      entry.commands = commands
    }
    this.schedule(paneKey, entry)
  }

  private schedule(paneKey: string, entry: ArmedWait, delayOverride?: number): void {
    entry.cancel?.()
    const remainingMs =
      delayOverride ?? WORKER_COMMAND_WAIT_MS - (this.now() - (entry.lastWakeAt ?? entry.since))
    entry.cancel = this.deps.setTimer(
      () => {
        entry.cancel = undefined
        void this.fire(paneKey, entry)
      },
      Math.max(0, remainingMs)
    ).cancel
  }

  private async fire(paneKey: string, entry: ArmedWait) {
    if (this.waits.get(paneKey) !== entry || entry.evaluating) {
      return
    }
    const row = this.deps.readHookRow(paneKey)
    if (!row || agentBackgroundWait(row)?.since !== entry.since) {
      this.clear(paneKey)
      return
    }
    const worker = this.deps.workersOf(paneKey, row)[0]
    if (!worker) {
      return
    }
    entry.evaluating = true
    try {
      const outcome = await evaluateCommandDeadline({
        ...worker,
        waitKey: `background:${entry.since}`,
        commands: entry.commands,
        waitStartedAt: entry.since,
        lastWakeAt: entry.lastWakeAt,
        now: this.now(),
        isStillValid: () => {
          const latest = this.deps.readHookRow(paneKey)
          return (
            this.waits.get(paneKey) === entry &&
            latest !== null &&
            agentBackgroundWait(latest)?.since === entry.since
          )
        },
        deps: this.deps
      })
      if (this.waits.get(paneKey) === entry && outcome.status === 'wait') {
        entry.lastWakeAt = outcome.lastWakeAt ?? entry.lastWakeAt
        this.schedule(paneKey, entry, outcome.remainingMs)
      }
    } catch (error) {
      console.warn('[orchestration] evaluating a background wait deadline failed', error)
    } finally {
      entry.evaluating = false
    }
  }
}
