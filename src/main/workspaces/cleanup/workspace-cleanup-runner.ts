import { randomUUID } from 'node:crypto'
import { WorkspaceCleanupScheduleClock } from './workspace-cleanup-schedule-clock'
import {
  saveWorkspaceCleanupSchedule,
  readWorkspaceCleanupScheduleFinished,
  recordWorkspaceCleanupScheduleFinished
} from './workspace-cleanup-schedule-settings'
import type {
  WorkspaceCleanupSchedule,
  WorkspaceCleanupScheduleStatus
} from '../../../shared/workspace-cleanup/workspace-cleanup-schedule'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  getDefaultWorkspaceCleanupRules,
  mergeWorkspaceCleanupRulesInput,
  type WorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupRuleReason } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { errorMessage } from '../../../shared/errors/error-message'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupReport,
  WorkspaceCleanupRun,
  WorkspaceCleanupRunRow,
  WorkspaceCleanupRunTrigger
} from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import { keptRunOutcome, summarizeWorkspaceCleanupRun } from './workspace-cleanup-run-summary'
import {
  appendWorkspaceCleanupRun,
  readWorkspaceCleanupRunHistory
} from './workspace-cleanup-run-history'
import {
  evaluateWorkspaceCleanupPass,
  hasNewCleanupEntry,
  isWorkspaceCleanupRulesChangeEvent,
  listEnabledWorkspaceCleanupRules,
  shouldRecordWorkspaceCleanupRun,
  type DecidedCleanupWorkspace
} from './workspace-cleanup-enabled-rules'
import {
  createPassBotAutomationIndex,
  type BotAutomationIndex
} from './workspace-cleanup-bot-automation-index'
import { ChatHistorySweepSchedule } from './chat-history/chat-history-sweep-schedule'

export type WorkspaceCleanupRunnerDeps = {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  historyDirectory: string
}

export class WorkspaceCleanupRunner {
  private current: Promise<WorkspaceCleanupRun> | null = null
  private currentRunId: string | null = null
  private reportedRunning = false
  // Every caller asking for the same rules while one evaluation runs shares it: reopened pages, several clients.
  private readonly previews = new Map<string, Promise<WorkspaceCleanupPreview>>()
  private enabledRules = new Set<string>()
  private chatHistoryParts: ReadonlySet<string> = new Set()
  private unsubscribe: (() => void) | null = null
  private readonly abort = new AbortController()

  private readonly scheduleClock: WorkspaceCleanupScheduleClock
  private readonly chatHistory: ChatHistorySweepSchedule

  constructor(private readonly deps: WorkspaceCleanupRunnerDeps) {
    this.chatHistory = new ChatHistorySweepSchedule(deps.store, this.abort.signal)
    this.scheduleClock = new WorkspaceCleanupScheduleClock({
      readSchedule: () => deps.store.getSettings().workspaceCleanupSchedule,
      readLastFinishedAt: () =>
        readWorkspaceCleanupScheduleFinished(deps.store, deps.historyDirectory),
      hasWork: () => this.enabledRules.size > 0 || this.chatHistoryParts.size > 0,
      hasWorkspaceRules: () => this.enabledRules.size > 0,
      chatHistoryDueAt: () => this.chatHistory.hourlyDueAt(),
      run: (trigger) => this.runScheduled(trigger)
    })
  }

  start(): void {
    if (this.unsubscribe) {
      return
    }
    this.enabledRules = listEnabledWorkspaceCleanupRules(this.deps.store)
    this.chatHistoryParts = this.chatHistory.enabledParts()
    this.unsubscribe = this.deps.runtime.onClientEvent(
      (event) => {
        if (isWorkspaceCleanupRulesChangeEvent(event)) {
          this.noteRulesChanged()
        }
      },
      // Counting as a consumer would turn on per-chunk terminal output scanning on headless hosts.
      { consumesTerminalSideEffects: false }
    )
    void this.scheduleClock.start()
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.scheduleClock.stop()
    this.abort.abort()
  }

  isRunning(): boolean {
    return this.current !== null
  }

  runNow(
    trigger: Extract<WorkspaceCleanupRunTrigger, 'run-now' | 'cli'>
  ): Promise<WorkspaceCleanupRun> {
    if (this.current) {
      return this.current
    }
    const id = randomUUID()
    this.currentRunId = id
    return this.track(this.execute(trigger, id))
  }

  startNow(trigger: Extract<WorkspaceCleanupRunTrigger, 'run-now' | 'cli'>): {
    id: string
    running: true
  } {
    if (this.current && this.currentRunId) {
      return { id: this.currentRunId, running: true }
    }
    const id = randomUUID()
    this.currentRunId = id
    void this.track(this.execute(trigger, id)).catch((error) => {
      console.error('[workspace-cleanup] Background run failed', error)
    })
    return { id, running: true }
  }

  scheduleStatus(): WorkspaceCleanupScheduleStatus {
    return this.scheduleClock.status()
  }

  async configureSchedule(
    schedule: WorkspaceCleanupSchedule
  ): Promise<WorkspaceCleanupScheduleStatus> {
    await saveWorkspaceCleanupSchedule(this.deps.store, schedule)
    this.scheduleClock.changed()
    return this.scheduleStatus()
  }

  preview(rules?: unknown): Promise<WorkspaceCleanupPreview> {
    const effective =
      rules !== undefined
        ? mergeWorkspaceCleanupRulesInput(this.globalRules(), rules)
        : this.globalRules()
    const key = JSON.stringify(effective)
    const shared = this.previews.get(key)
    if (shared) {
      return shared
    }
    const evaluation = this.evaluatePreview(effective)
    this.previews.set(key, evaluation)
    void evaluation
      .catch(() => undefined)
      .finally(() => {
        if (this.previews.get(key) === evaluation) {
          this.previews.delete(key)
        }
      })
    return evaluation
  }

  private async evaluatePreview(rules: WorkspaceCleanupRules): Promise<WorkspaceCleanupPreview> {
    const evaluatedAt = Date.now()
    const decided = await this.evaluate(rules, evaluatedAt)
    return { evaluatedAt, rows: decided.map(({ ref, evaluation }) => ({ ...ref, evaluation })) }
  }

  async report(): Promise<WorkspaceCleanupReport> {
    const runs = await readWorkspaceCleanupRunHistory(this.deps.historyDirectory)
    const running = this.isRunning()
    if (running) {
      this.reportedRunning = true
    }
    return {
      runs,
      running,
      ...(this.currentRunId ? { currentRunId: this.currentRunId } : {}),
      automaticSchedule: this.scheduleStatus(),
      nextRunAt: this.scheduleClock.status().nextRunAt
    }
  }

  private globalRules(): WorkspaceCleanupRules {
    return this.deps.store.getSettings().workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules()
  }

  private async runScheduled(trigger: WorkspaceCleanupRunTrigger): Promise<void> {
    const joined = this.current
    await joined?.catch(() => undefined)
    if (joined && trigger !== 'settings') {
      return
    }
    if (
      this.unsubscribe &&
      (this.enabledRules.size > 0 || this.chatHistory.isDue(trigger, Date.now()))
    ) {
      const id = randomUUID()
      this.currentRunId = id
      await this.track(this.execute(trigger, id))
    }
  }

  private noteRulesChanged(): void {
    const previous = this.enabledRules
    const chatHistoryWasOn = this.chatHistoryParts
    this.enabledRules = listEnabledWorkspaceCleanupRules(this.deps.store)
    this.chatHistoryParts = this.chatHistory.enabledParts()
    if (
      hasNewCleanupEntry(this.enabledRules, previous) ||
      hasNewCleanupEntry(this.chatHistoryParts, chatHistoryWasOn)
    ) {
      this.scheduleClock.rulesChanged()
    }
  }

  private track(run: Promise<WorkspaceCleanupRun>): Promise<WorkspaceCleanupRun> {
    this.current = run
    this.reportedRunning = false
    const clear = (): void => {
      if (this.current === run) {
        this.current = null
        this.currentRunId = null
        this.reportedRunning = false
      }
    }
    void run.then(clear, clear)
    return run
  }

  private evaluate(
    globalRules: WorkspaceCleanupRules,
    now: number,
    readAutomationIndex?: () => BotAutomationIndex
  ): Promise<DecidedCleanupWorkspace[]> {
    return evaluateWorkspaceCleanupPass({
      ...this.deps,
      globalRules,
      now,
      reviewNow: () => Date.now(),
      readAutomationIndex,
      signal: this.abort.signal
    })
  }

  private async execute(
    trigger: WorkspaceCleanupRunTrigger,
    id: string
  ): Promise<WorkspaceCleanupRun> {
    const startedAt = Date.now()
    const rows: WorkspaceCleanupRunRow[] = []
    let error: string | undefined
    const passAutomationIndex = createPassBotAutomationIndex(this.deps.store, this.deps.runtime)
    try {
      const removals: (DecidedCleanupWorkspace & { reason: WorkspaceCleanupRuleReason })[] = []
      // With no rule on every workspace is kept unwatched, so skip the Git reads behind that verdict.
      const decided =
        this.enabledRules.size > 0
          ? await this.evaluate(this.globalRules(), startedAt, passAutomationIndex.read)
          : []
      for (const { workspace, ref, evaluation } of decided) {
        if (evaluation.action === 'delete') {
          removals.push({ workspace, ref, evaluation, reason: evaluation.reason })
        } else {
          rows.push({ ...ref, ...keptRunOutcome(evaluation) })
        }
      }
      // Nested checkouts first, so a parent's removal never sweeps a child it did not re-check.
      removals.sort((a, b) => b.ref.path.length - a.ref.path.length)
      const removalResults = await removeWorkspacesForCleanup({
        ...this.deps,
        globalRules: () => this.globalRules(),
        removals,
        now: () => Date.now(),
        readAutomationIndex: passAutomationIndex.read,
        signal: this.abort.signal
      })
      for (const { ref, reason, outcome } of removalResults) {
        rows.push({ ...ref, reason, ...outcome })
      }
    } catch (cause) {
      error = errorMessage(cause)
    } finally {
      passAutomationIndex.dispose()
    }
    // After removals, so this run's deleted workspaces are gone from disk; a rule failure doesn't block it.
    const chatHistory = await this.chatHistory.sweepIfDue(trigger, startedAt, this.abort.signal)
    const run = summarizeWorkspaceCleanupRun({
      id,
      trigger,
      startedAt,
      finishedAt: Date.now(),
      rows,
      ...(chatHistory ? { chatHistory } : {}),
      ...(error ? { error } : {})
    })
    const persist = shouldRecordWorkspaceCleanupRun(this.deps.store, run)
    if (persist) {
      try {
        await appendWorkspaceCleanupRun(this.deps.historyDirectory, run)
      } catch (error) {
        console.error('[workspace-cleanup] Could not save the run report', error)
      }
    }
    await recordWorkspaceCleanupScheduleFinished(this.deps.store, run.finishedAt)
    // Clear `current` atomically before notifying so no late `report()` can return `running: true` without a finish event.
    const shouldNotify = persist || this.reportedRunning
    this.current = null
    this.currentRunId = null
    this.scheduleClock.finished(run.finishedAt)
    this.reportedRunning = false
    if (shouldNotify) {
      const { rows: _rows, ...summary } = run
      this.deps.runtime.notifyWorkspaceCleanupRunFinished(summary)
    }
    return run
  }
}
