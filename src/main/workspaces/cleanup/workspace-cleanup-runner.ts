import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  getDefaultWorkspaceCleanupRules,
  mergeWorkspaceCleanupRulesInput,
  type WorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { errorMessage } from '../../../shared/errors/error-message'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupReport,
  WorkspaceCleanupRun,
  WorkspaceCleanupRunRow,
  WorkspaceCleanupRunTrigger
} from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import { summarizeWorkspaceCleanupRun } from './workspace-cleanup-run-summary'
import {
  appendWorkspaceCleanupRun,
  readWorkspaceCleanupRunHistory
} from './workspace-cleanup-run-history'
import {
  evaluateWorkspaceCleanupPass,
  hasNewCleanupEntry,
  isWorkspaceCleanupRulesChangeEvent,
  listEnabledWorkspaceCleanupRules,
  partitionDecidedWorkspaceCleanups,
  shouldRecordWorkspaceCleanupRun,
  type DecidedCleanupWorkspace
} from './workspace-cleanup-enabled-rules'
import {
  createPassBotAutomationIndex,
  type BotAutomationIndex
} from './workspace-cleanup-bot-automation-index'
import { ChatHistorySweepSchedule } from './chat-history/chat-history-sweep-schedule'
import { runWithGitCause } from '../../observability/git-operation-cause'
import {
  WorkspaceCleanupGitEvidenceReuse,
  type WorkspaceCleanupGitEvidencePass
} from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'
import {
  awakeMsOf,
  reportedWorkspaceCleanupNextRunAt,
  scheduledDelayAfterRun,
  SETTINGS_DEBOUNCE_MS,
  STARTUP_DELAY_MS,
  startupDelayAfterLastRun
} from './workspace-cleanup-run-schedule'

const RUNNER_GIT_CAUSE = { family: 'cleanup', reason: 'cleanup-runner', cache: 'uncached' } as const

export type WorkspaceCleanupRunnerDeps = {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  /** Profile storage directory: the run history and space-analysis sidecars live here. */
  historyDirectory: string
}

/** Applies the user's cleanup rules to the workspaces this process owns, one run at a time. */
// Startup and user-asked runs read everything fresh; hourly runs reuse unchanged kept rows.
function reusesEvidence(trigger: WorkspaceCleanupRunTrigger): boolean {
  return trigger === 'hourly'
}

export class WorkspaceCleanupRunner {
  private readonly deps: WorkspaceCleanupRunnerDeps
  private current: Promise<WorkspaceCleanupRun> | null = null
  private currentTrigger: WorkspaceCleanupRunTrigger | null = null
  private reportedRunning = false
  // Every caller asking for the same rules while one evaluation runs shares it: reopened pages, several clients.
  private readonly previews = new Map<string, Promise<WorkspaceCleanupPreview>>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private nextRunAt: number | null = null
  private nextTrigger: WorkspaceCleanupRunTrigger | null = null
  private enabledRules = new Set<string>()
  private chatHistoryParts: ReadonlySet<string> = new Set()
  private unsubscribe: (() => void) | null = null
  private readonly abort = new AbortController()
  private readonly evidenceReuse = new WorkspaceCleanupGitEvidenceReuse()

  private readonly chatHistory: ChatHistorySweepSchedule

  constructor(deps: WorkspaceCleanupRunnerDeps) {
    this.deps = deps
    this.chatHistory = new ChatHistorySweepSchedule(deps.store, this.abort.signal)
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
    this.schedule(STARTUP_DELAY_MS, 'startup')
    void this.deferStartupAfterLastRun()
  }

  /** Pushes the startup run out while the last finished run's idle time, earned before the restart, lasts. */
  private async deferStartupAfterLastRun(): Promise<void> {
    try {
      const runs = await readWorkspaceCleanupRunHistory(this.deps.historyDirectory)
      // A run that could not finish (cancelled at quit) read only part of the fleet; it earns no idle time.
      const lastRun = runs.find((run) => run.error === undefined)
      const delayMs = startupDelayAfterLastRun(lastRun, Date.now())
      // Only the untouched startup timer moves: a rules change or a run asked for meanwhile wins.
      if (
        delayMs > STARTUP_DELAY_MS &&
        this.unsubscribe &&
        this.timer &&
        this.nextTrigger === 'startup'
      ) {
        this.schedule(delayMs, 'startup')
      }
    } catch (error) {
      console.error('[workspace-cleanup] Could not read the last run before startup', error)
    }
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = null
    this.nextRunAt = null
    this.abort.abort()
  }

  isRunning(): boolean {
    return this.current !== null
  }

  /** Runs now, or joins a run already going that reads fresh: runs never overlap. */
  async runNow(
    trigger: Extract<WorkspaceCleanupRunTrigger, 'run-now' | 'cli'>
  ): Promise<WorkspaceCleanupRun> {
    while (this.current && this.currentTrigger && reusesEvidence(this.currentTrigger)) {
      await this.current.catch(() => undefined)
    }
    return this.current ?? this.track(this.execute(trigger), trigger)
  }

  /** What a run would do now, removing nothing; `rules` previews other global rules. */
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
      nextRunAt: reportedWorkspaceCleanupNextRunAt({
        nextRunAt: this.nextRunAt,
        nextTrigger: this.nextTrigger,
        rulesOn: this.enabledRules.size > 0,
        chatHistoryOn: this.chatHistoryParts.size > 0,
        chatHistoryDueAt: () => this.chatHistory.hourlyDueAt()
      })
    }
  }

  private globalRules(): WorkspaceCleanupRules {
    return this.deps.store.getSettings().workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules()
  }

  private schedule(delayMs: number, trigger: WorkspaceCleanupRunTrigger): void {
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.nextRunAt = Date.now() + delayMs
    this.nextTrigger = trigger
    this.timer = setTimeout(() => {
      this.timer = null
      void this.runScheduled(trigger)
    }, delayMs)
    this.timer.unref?.()
  }

  private async runScheduled(trigger: WorkspaceCleanupRunTrigger): Promise<void> {
    let ranMs = 0
    try {
      // A run already going may have read the rules before the change that scheduled this one.
      await this.current?.catch(() => undefined)
      // Off by default: with nothing due, a scheduled run costs nothing and leaves no record.
      if (
        this.unsubscribe &&
        (this.enabledRules.size > 0 || this.chatHistory.isDue(trigger, Date.now()))
      ) {
        ranMs = await awakeMsOf(() => this.current ?? this.track(this.execute(trigger), trigger))
      }
    } catch (error) {
      console.error('[workspace-cleanup] Scheduled run failed', error)
    } finally {
      // A rule change during this run already queued its own run; don't push it out an hour.
      if (this.unsubscribe && !this.timer) {
        this.schedule(scheduledDelayAfterRun(ranMs), 'hourly')
      }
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
      this.schedule(SETTINGS_DEBOUNCE_MS, 'settings')
    }
  }

  private track(
    run: Promise<WorkspaceCleanupRun>,
    trigger: WorkspaceCleanupRunTrigger
  ): Promise<WorkspaceCleanupRun> {
    this.current = run
    this.currentTrigger = trigger
    this.reportedRunning = false
    void run.finally(() => {
      if (this.current === run) {
        this.current = null
        this.reportedRunning = false
      }
    })
    return run
  }

  private evaluate(
    globalRules: WorkspaceCleanupRules,
    now: number,
    readAutomationIndex?: () => BotAutomationIndex,
    gitEvidenceReuse?: WorkspaceCleanupGitEvidencePass
  ): Promise<DecidedCleanupWorkspace[]> {
    return runWithGitCause(RUNNER_GIT_CAUSE, undefined, () =>
      evaluateWorkspaceCleanupPass({
        store: this.deps.store,
        runtime: this.deps.runtime,
        historyDirectory: this.deps.historyDirectory,
        globalRules,
        now,
        reviewNow: () => Date.now(),
        readAutomationIndex,
        gitEvidenceReuse,
        signal: this.abort.signal
      })
    )
  }

  private async execute(trigger: WorkspaceCleanupRunTrigger): Promise<WorkspaceCleanupRun> {
    const startedAt = Date.now()
    const rows: WorkspaceCleanupRunRow[] = []
    let error: string | undefined
    const passAutomationIndex = createPassBotAutomationIndex(this.deps.store, this.deps.runtime)
    try {
      const pass = this.evidenceReuse.beginPass({ reuse: reusesEvidence(trigger), now: startedAt })
      // With no rule on every workspace is kept unwatched, so skip the Git reads behind that verdict.
      const decided =
        this.enabledRules.size > 0
          ? await this.evaluate(this.globalRules(), startedAt, passAutomationIndex.read, pass)
          : []
      const { keptRows, keptIds, removals } = partitionDecidedWorkspaceCleanups(decided)
      rows.push(...keptRows)
      pass.commit(keptIds)
      // Nested checkouts first, so a parent's removal never sweeps a child it did not re-check.
      removals.sort((a, b) => b.ref.path.length - a.ref.path.length)
      const removalResults = await runWithGitCause(RUNNER_GIT_CAUSE, undefined, () =>
        removeWorkspacesForCleanup({
          runtime: this.deps.runtime,
          store: this.deps.store,
          globalRules: () => this.globalRules(),
          removals,
          now: () => Date.now(),
          readAutomationIndex: passAutomationIndex.read,
          signal: this.abort.signal
        })
      )
      for (const { ref, reason, outcome } of removalResults) {
        rows.push({ ...ref, reason, ...outcome })
      }
    } catch (cause) {
      error = errorMessage(cause)
    } finally {
      passAutomationIndex.dispose()
    }
    // After removals, so this run's deleted workspaces are gone from disk; a rule failure doesn't block it.
    const sweep = await this.chatHistory.sweepIfDue(trigger, startedAt)
    const run = summarizeWorkspaceCleanupRun({
      id: randomUUID(),
      trigger,
      startedAt,
      finishedAt: Date.now(),
      rows,
      chatHistory: sweep.chatHistory,
      error: [error, sweep.error].filter(Boolean).join('\n') || undefined
    })
    const persist = shouldRecordWorkspaceCleanupRun(this.deps.store, run)
    if (persist) {
      try {
        await appendWorkspaceCleanupRun(this.deps.historyDirectory, run)
      } catch (error) {
        console.error('[workspace-cleanup] Could not save the run report', error)
      }
    }
    // Clear `current` atomically before notifying so no late `report()` can return `running: true` without a finish event.
    const shouldNotify = persist || this.reportedRunning
    this.current = null
    this.reportedRunning = false
    if (shouldNotify) {
      const { rows: _rows, ...summary } = run
      this.deps.runtime.notifyWorkspaceCleanupRunFinished(summary)
    }
    return run
  }
}
