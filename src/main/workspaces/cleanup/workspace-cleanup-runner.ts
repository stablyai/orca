import * as gate from './workspace-cleanup-run-gate'
import type { WorkspaceCleanupApplyResult } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import type { WorkspaceCleanupRunnerDeps } from './workspace-cleanup-runner-evaluation'
export type { WorkspaceCleanupRunnerDeps } from './workspace-cleanup-runner-evaluation'
import * as evaluation from './workspace-cleanup-runner-evaluation'
import { WorkspaceCleanupPreviews } from './workspace-cleanup-previews'
import { randomUUID } from 'node:crypto'
import { WorkspaceCleanupScheduleClock } from './workspace-cleanup-schedule-clock'
import * as scheduleSettings from './workspace-cleanup-schedule-settings'
import type * as scheduleTypes from '../../../shared/workspace-cleanup/workspace-cleanup-schedule'
import {
  getDefaultWorkspaceCleanupRules,
  type WorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { errorMessage } from '../../../shared/errors/error-message'
import type * as cleanup from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import { measureRemovalSizes } from './workspace-cleanup-removal-sizes'
import { summarizeWorkspaceCleanupRun } from './workspace-cleanup-run-summary'
import { readWorkspaceCleanupRunHistory } from './workspace-cleanup-run-history'
import * as enabledRulesApi from './workspace-cleanup-enabled-rules'
import { createPassBotAutomationIndex } from './workspace-cleanup-bot-automation-index'
import { ChatHistorySweepSchedule } from './chat-history/chat-history-sweep-schedule'
import { OldOrcaChats } from './chat-history/old-orca-chats'
import { runWithGitCause } from '../../observability/git-operation-cause'

import { WorkspaceCleanupScanCancelledError } from '../../ipc/workspace-cleanup/workspace-cleanup-scan-primitives'
import { WorkspaceCleanupProgress } from './workspace-cleanup-progress'
import { readWorkspaceCleanupStartupDelay, reusesEvidence } from './workspace-cleanup-run-schedule'

export class WorkspaceCleanupRunner {
  private currentRunId: string | null = null
  private readonly previews: WorkspaceCleanupPreviews
  private readonly evaluate: ReturnType<typeof evaluation.createWorkspaceCleanupRunnerEvaluation>
  private enabledRules = new Set<string>()
  readonly oldOrcaChats: OldOrcaChats
  private unsubscribe: (() => void) | null = null
  private readonly abort = new AbortController()
  private readonly runGate: gate.WorkspaceCleanupRunGate
  private readonly progress: WorkspaceCleanupProgress
  private readonly scheduleClock: WorkspaceCleanupScheduleClock
  private readonly chatHistory: ChatHistorySweepSchedule
  private readonly recordRun: ReturnType<typeof enabledRulesApi.createWorkspaceCleanupRunRecorder>

  constructor(private readonly deps: WorkspaceCleanupRunnerDeps) {
    this.runGate = new gate.WorkspaceCleanupRunGate(deps.store, this.abort.signal)
    this.evaluate = evaluation.createWorkspaceCleanupRunnerEvaluation(deps, this.abort.signal)
    this.previews = new WorkspaceCleanupPreviews((input, now) =>
      this.evaluate(input.rules, now, undefined, undefined, input.repoOverride)
    )
    this.progress = new WorkspaceCleanupProgress(deps.historyDirectory, this.abort.signal)
    this.chatHistory = new ChatHistorySweepSchedule(deps.store, this.abort.signal)
    this.oldOrcaChats = new OldOrcaChats(deps.store, this.abort.signal, this.chatHistory)
    this.recordRun = enabledRulesApi.createWorkspaceCleanupRunRecorder(
      deps.store,
      deps.historyDirectory
    )
    this.scheduleClock = new WorkspaceCleanupScheduleClock({
      readSchedule: () => deps.store.getSettings().workspaceCleanupSchedule,
      readStartupDelay: () =>
        readWorkspaceCleanupStartupDelay(deps.historyDirectory, this.progress.load()),
      hasBacklog: () => this.progress.hasBacklog(),
      readLastFinishedAt: () =>
        scheduleSettings.readWorkspaceCleanupScheduleFinished(deps.store, deps.historyDirectory),
      hasWork: () => this.enabledRules.size > 0 || this.oldOrcaChats.cleanupEnabled,
      hasWorkspaceRules: () => this.enabledRules.size > 0,
      chatHistoryDueAt: () => this.chatHistory.hourlyDueAt(),
      run: (trigger) => this.runScheduled(trigger)
    })
  }

  start(): void {
    if (this.unsubscribe) {
      return
    }
    this.enabledRules = enabledRulesApi.listEnabledWorkspaceCleanupRules(this.deps.store)
    this.oldOrcaChats.rememberEnabledParts()
    this.unsubscribe = this.deps.runtime.onClientEvent(
      (event) => {
        if (enabledRulesApi.isWorkspaceCleanupRulesChangeEvent(event)) {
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
    return this.manual !== null || this.runGate.current !== null
  }

  applyRules(input: gate.WorkspaceCleanupRuleApplyInput): Promise<WorkspaceCleanupApplyResult> {
    return this.runGate.apply(input, (selection) => {
      const id = randomUUID()
      this.currentRunId = id
      return this.execute('settings', id, selection)
    })
  }

  private manual: { id: string; result: Promise<cleanup.WorkspaceCleanupRun> } | null = null

  runNow(trigger: Extract<cleanup.WorkspaceCleanupRunTrigger, 'run-now' | 'cli'>) {
    return this.requestManual(trigger).result
  }

  async startNow(trigger: Extract<cleanup.WorkspaceCleanupRunTrigger, 'run-now' | 'cli'>) {
    const { id, result } = this.requestManual(trigger)
    void result.catch((error) => console.error('[workspace-cleanup] Background run failed', error))
    return { id, running: true as const }
  }

  private requestManual(trigger: Extract<cleanup.WorkspaceCleanupRunTrigger, 'run-now' | 'cli'>) {
    if (this.manual) {
      return this.manual
    }
    const gate = this.runGate
    if (
      !gate.pending &&
      gate.current &&
      this.currentRunId &&
      gate.activeTrigger &&
      !reusesEvidence(gate.activeTrigger)
    ) {
      return { id: this.currentRunId, result: gate.current }
    }
    const id = randomUUID()
    const result = (async () => {
      while (gate.pending || gate.current) {
        await (gate.pending ?? gate.current)?.catch(() => undefined)
      }
      this.abort.signal.throwIfAborted()
      this.currentRunId = id
      return gate.track(this.execute(trigger, id), trigger)
    })().finally(() => {
      if (this.manual?.id === id) {
        this.manual = null
      }
    })
    this.manual = { id, result }
    return this.manual
  }

  scheduleStatus(): scheduleTypes.WorkspaceCleanupScheduleStatus {
    return this.scheduleClock.status()
  }

  async configureSchedule(
    schedule: scheduleTypes.WorkspaceCleanupSchedule
  ): Promise<scheduleTypes.WorkspaceCleanupScheduleStatus> {
    await scheduleSettings.saveWorkspaceCleanupSchedule(this.deps.store, schedule)
    this.scheduleClock.changed()
    return this.scheduleStatus()
  }

  preview(
    rules?: unknown,
    repoOverride?: { repoId: string; policy: unknown }
  ): Promise<cleanup.WorkspaceCleanupPreview> {
    const input = enabledRulesApi.resolveWorkspaceCleanupPreviewInput(
      this.deps.store,
      rules,
      repoOverride
    )
    return this.previews.get(input)
  }

  async report(): Promise<cleanup.WorkspaceCleanupReport> {
    const runs = await readWorkspaceCleanupRunHistory(this.deps.historyDirectory)
    const running = this.isRunning()
    if (running) {
      this.runGate.reportedRunning = true
    }
    return {
      runs,
      running,
      currentRunId: this.manual?.id ?? this.currentRunId ?? undefined,
      automaticSchedule: this.scheduleStatus(),
      nextRunAt: this.scheduleClock.status().nextRunAt
    }
  }

  private globalRules(): WorkspaceCleanupRules {
    return this.deps.store.getSettings().workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules()
  }

  private async runScheduled(trigger: cleanup.WorkspaceCleanupRunTrigger): Promise<void> {
    const joined = this.runGate.pending ?? this.runGate.current
    await joined?.catch(() => undefined)
    if (this.runGate.pending || this.runGate.current || (joined && trigger !== 'settings')) {
      return
    }
    if (
      !this.unsubscribe ||
      !(this.enabledRules.size > 0 || this.chatHistory.isDue(trigger, Date.now()))
    ) {
      return
    }
    let ranMs = 0
    try {
      const id = randomUUID()
      this.currentRunId = id
      ranMs = await this.progress.measureRun(() =>
        this.runGate.track(this.execute(trigger, id), trigger)
      )
    } catch (error) {
      console.error('[workspace-cleanup] Scheduled run failed', error)
    } finally {
      this.scheduleClock.finished(Date.now(), {
        ranMs,
        backlog: this.progress.hasBacklog(),
        nextDelayMs: this.progress.nextDelayMs(ranMs)
      })
    }
  }

  private noteRulesChanged(): void {
    const previous = this.enabledRules
    this.enabledRules = enabledRulesApi.listEnabledWorkspaceCleanupRules(this.deps.store)
    const newChatHistoryParts = this.oldOrcaChats.hasNewEnabledParts()
    if (enabledRulesApi.hasNewCleanupEntry(this.enabledRules, previous) || newChatHistoryParts) {
      this.scheduleClock.rulesChanged()
    }
  }

  private async execute(
    trigger: cleanup.WorkspaceCleanupRunTrigger,
    id: string,
    only?: gate.WorkspaceCleanupScopedSelection
  ): Promise<cleanup.WorkspaceCleanupRun> {
    const startedAt = Date.now()
    const rows: cleanup.WorkspaceCleanupRunRow[] = []
    let error: string | undefined
    const passAutomationIndex = createPassBotAutomationIndex(this.deps.store, this.deps.runtime)
    try {
      const pass = only ? undefined : await this.progress.beginPass(trigger, startedAt)
      // With no rule on every workspace is kept unwatched, so skip the Git reads behind that verdict.
      const decided =
        only || this.enabledRules.size > 0
          ? await this.evaluate(
              this.globalRules(),
              startedAt,
              passAutomationIndex.read,
              pass,
              undefined,
              only?.ids
            )
          : []
      const { keptRows, keptIds, removals } = enabledRulesApi.partitionDecidedWorkspaceCleanups(
        only ? gate.filterScopedCleanupDecided(decided, only) : decided
      )
      rows.push(...keptRows)
      pass?.commit(keptIds)
      await measureRemovalSizes(removals, this.abort.signal)
      // Nested checkouts first, so a parent's removal never sweeps a child it did not re-check.
      removals.sort((a, b) => b.ref.path.length - a.ref.path.length)
      const removalResults = await runWithGitCause(evaluation.RUNNER_GIT_CAUSE, undefined, () =>
        removeWorkspacesForCleanup({
          runtime: this.deps.runtime,
          store: this.deps.store,
          globalRules: () => this.globalRules(),
          removals,
          now: () => Date.now(),
          readAutomationIndex: passAutomationIndex.read,
          expectedBranches: only?.expectedBranches,
          signal: this.abort.signal
        })
      )
      for (const { ref, reason, outcome } of removalResults) {
        rows.push({ ...ref, reason, ...outcome })
      }
    } catch (cause) {
      if (!(cause instanceof WorkspaceCleanupScanCancelledError && this.abort.signal.aborted)) {
        error = errorMessage(cause)
      }
    } finally {
      passAutomationIndex.dispose()
    }
    const stopped = this.abort.signal.aborted
    // After removals, so this run's deleted workspaces are gone from disk; a rule failure doesn't block it.
    const sweep = stopped || only ? {} : await this.chatHistory.sweepIfDue(trigger, startedAt)
    const run = summarizeWorkspaceCleanupRun({
      id,
      trigger,
      startedAt,
      finishedAt: Date.now(),
      rows,
      chatHistory: sweep.chatHistory,
      error: [error, sweep.error].filter(Boolean).join('\n') || undefined
    })
    if (!stopped || run.counts.removed > 0 || run.counts.archived > 0) {
      if (!only) {
        this.progress.noteRun(run)
        await scheduleSettings.recordWorkspaceCleanupScheduleFinished(
          this.deps.store,
          run.finishedAt
        )
      }
      const shouldNotify = (await this.recordRun(run, rows)) || this.runGate.reportedRunning
      this.runGate.current = null
      this.currentRunId = null
      if (!only) {
        this.scheduleClock.finished(run.finishedAt)
      }
      this.runGate.reportedRunning = false
      if (shouldNotify) {
        const { rows: _rows, ...summary } = run
        this.deps.runtime.notifyWorkspaceCleanupRunFinished(summary)
      }
    }
    return run
  }
}
