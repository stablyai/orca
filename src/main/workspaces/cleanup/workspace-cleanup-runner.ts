import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  getDefaultWorkspaceCleanupRules,
  type WorkspaceCleanupRepoOverride,
  type WorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { explainWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-evaluation'
import { errorMessage } from '../../../shared/errors/error-message'
import type {
  WorkspaceCleanupApplyResult,
  WorkspaceCleanupPreview,
  WorkspaceCleanupReport,
  WorkspaceCleanupRun,
  WorkspaceCleanupRunRow,
  WorkspaceCleanupRunTrigger
} from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import * as bo from '../../telemetry/bot-cleanup-outcomes'
import { measureRemovalSizes } from './workspace-cleanup-removal-sizes'
import { summarizeWorkspaceCleanupRun } from './workspace-cleanup-run-summary'
import { readWorkspaceCleanupRunHistory } from './workspace-cleanup-run-history'
import {
  createWorkspaceCleanupRunRecorder,
  evaluateWorkspaceCleanupPass,
  hasNewCleanupEntry,
  isWorkspaceCleanupRulesChangeEvent,
  listEnabledWorkspaceCleanupRules,
  partitionDecidedWorkspaceCleanups,
  resolveWorkspaceCleanupPreviewInput,
  type DecidedCleanupWorkspace
} from './workspace-cleanup-enabled-rules'
import * as botAuto from './scan/workspace-cleanup-bot-automation-index'
import { ChatHistorySweepSchedule } from './chat-history/chat-history-sweep-schedule'
import { OldOrcaChats } from './chat-history/old-orca-chats'
import { runWithGitCause } from '../../observability/git-operation-cause'
import type { WorkspaceCleanupGitEvidencePass } from './scan/workspace-cleanup-git-evidence-reuse'
import { WorkspaceCleanupScanCancelledError } from './scan/workspace-cleanup-scan-primitives'
import { WorkspaceCleanupProgress } from './workspace-cleanup-progress'
import {
  filterScopedCleanupDecided,
  WorkspaceCleanupRunGate,
  type WorkspaceCleanupRuleApplyInput,
  type WorkspaceCleanupScopedSelection
} from './workspace-cleanup-run-gate'
import * as sched from './workspace-cleanup-run-schedule'

const RUNNER_GIT_CAUSE = { family: 'cleanup', reason: 'cleanup-runner', cache: 'uncached' } as const
export type WorkspaceCleanupRunnerDeps = {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  /** Profile storage directory: the run history and space-analysis sidecars live here. */
  historyDirectory: string
}

/** Applies the user's cleanup rules to the workspaces this process owns, one run at a time. */
export class WorkspaceCleanupRunner {
  private timer: ReturnType<typeof setTimeout> | null = null
  private nextRunAt: number | null = null
  private nextTrigger: WorkspaceCleanupRunTrigger | null = null
  private enabledRules = new Set<string>()
  readonly oldOrcaChats: OldOrcaChats
  private unsubscribe: (() => void) | null = null
  private readonly abort = new AbortController()
  private readonly runGate: WorkspaceCleanupRunGate
  private readonly progress: WorkspaceCleanupProgress
  private readonly chatHistory: ChatHistorySweepSchedule
  private readonly recordRun: ReturnType<typeof createWorkspaceCleanupRunRecorder>
  private readonly trackBotCleanup = bo.createBotWorkspaceCleanupTracker()

  constructor(private readonly deps: WorkspaceCleanupRunnerDeps) {
    this.runGate = new WorkspaceCleanupRunGate(deps.store, this.abort.signal)
    this.progress = new WorkspaceCleanupProgress(deps.historyDirectory, this.abort.signal)
    this.chatHistory = new ChatHistorySweepSchedule(deps.store, this.abort.signal)
    this.oldOrcaChats = new OldOrcaChats(deps.store, this.abort.signal, this.chatHistory)
    this.recordRun = createWorkspaceCleanupRunRecorder(deps.store, deps.historyDirectory)
  }

  /** `afterRuleLessStartup`: started late, as a runner from a startup with nothing on would be by now. */
  start(afterRuleLessStartup = false): void {
    if (this.unsubscribe) {
      return
    }
    if (!afterRuleLessStartup) {
      this.enabledRules = listEnabledWorkspaceCleanupRules(this.deps.store)
      this.oldOrcaChats.rememberEnabledParts()
    }
    this.unsubscribe = this.deps.runtime.parts.events.clientEvents.on(
      (event) => {
        if (isWorkspaceCleanupRulesChangeEvent(event)) {
          this.noteRulesChanged()
        }
      },
      // Counting as a consumer would turn on per-chunk terminal output scanning on headless hosts.
      { consumesTerminalSideEffects: false }
    )
    this.schedule(sched.STARTUP_DELAY_MS, 'startup')
    // Only the untouched startup timer moves: a rules change or a run asked for meanwhile wins.
    void sched.deferStartupRun(this.deps.historyDirectory, this.progress.load(), (delayMs) => {
      if (this.timer && this.nextTrigger === 'startup') {
        this.schedule(delayMs, 'startup')
      }
    })
    if (afterRuleLessStartup) {
      this.noteRulesChanged()
    }
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    clearTimeout(this.timer ?? undefined)
    this.timer = null
    this.nextRunAt = null
    this.abort.abort()
  }

  isRunning(): boolean {
    return this.runGate.current !== null
  }

  runNow(trigger: 'run-now' | 'cli'): Promise<WorkspaceCleanupRun> {
    return this.runGate.runNow(trigger, () => this.execute(trigger))
  }

  applyRules(input: WorkspaceCleanupRuleApplyInput): Promise<WorkspaceCleanupApplyResult> {
    return this.runGate.apply(input, (selection) => this.execute('settings', selection))
  }

  /** What a run would do now, removing nothing; `rules` previews global rules and `repoOverride` previews one project's policy. */
  async preview(
    rules?: unknown,
    repoOverride?: { repoId: string; policy: unknown },
    explain = false
  ): Promise<WorkspaceCleanupPreview> {
    const input = resolveWorkspaceCleanupPreviewInput(this.deps.store, rules, repoOverride)
    const evaluatedAt = Date.now()
    const decided = await this.evaluate(input.rules, evaluatedAt, {
      repoOverride: input.repoOverride
    })
    return {
      evaluatedAt,
      rows: decided.map(({ workspace, ref, evaluation }) => ({
        ...ref,
        ...(workspace.folderSiblings.length > 1
          ? { folderKey: workspace.localFolderKey ?? workspace.folderSiblings[0] }
          : {}),
        evaluation,
        ...(explain && evaluation.action === 'keep'
          ? {
              ruleChecks: explainWorkspaceCleanupRules(
                workspace.input,
                workspace.policy,
                evaluatedAt,
                ref.branch,
                evaluation.cause
              )
            }
          : {})
      }))
    }
  }

  async report(): Promise<WorkspaceCleanupReport> {
    const runs = await readWorkspaceCleanupRunHistory(this.deps.historyDirectory)
    const running = this.isRunning()
    this.runGate.reportedRunning ||= running
    return {
      runs,
      running,
      nextRunAt: sched.reportedWorkspaceCleanupNextRunAt({
        nextRunAt: this.nextRunAt,
        nextTrigger: this.nextTrigger,
        rulesOn: this.enabledRules.size > 0,
        chatHistoryOn: this.oldOrcaChats.cleanupEnabled,
        chatHistoryDueAt: () => this.chatHistory.hourlyDueAt()
      })
    }
  }

  private globalRules(): WorkspaceCleanupRules {
    return this.deps.store.getSettings().workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules()
  }

  private schedule(delayMs: number, trigger: WorkspaceCleanupRunTrigger): void {
    clearTimeout(this.timer ?? undefined)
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
      await this.runGate.current?.catch(() => undefined)
      while (this.runGate.pending) {
        await this.runGate.pending.catch(() => undefined)
      }
      // Off by default: with nothing due, a scheduled run costs nothing and leaves no record.
      if (
        this.unsubscribe &&
        (this.enabledRules.size > 0 || this.chatHistory.isDue(trigger, Date.now()))
      ) {
        ranMs = await this.progress.measureRun(
          () => this.runGate.current ?? this.runGate.track(this.execute(trigger), trigger)
        )
      }
    } catch (error) {
      console.error('[workspace-cleanup] Scheduled run failed', error)
    } finally {
      // A rule change during this run already queued its own run; don't push it out an hour.
      if (this.unsubscribe && !this.timer) {
        this.schedule(this.progress.nextDelayMs(ranMs), 'hourly')
      }
    }
  }

  private noteRulesChanged(): void {
    const previous = this.enabledRules
    this.enabledRules = listEnabledWorkspaceCleanupRules(this.deps.store)
    const newChatHistoryParts = this.oldOrcaChats.hasNewEnabledParts()
    if (hasNewCleanupEntry(this.enabledRules, previous) || newChatHistoryParts) {
      this.schedule(sched.SETTINGS_DEBOUNCE_MS, 'settings')
    }
  }

  private evaluate(
    globalRules: WorkspaceCleanupRules,
    now: number,
    options: {
      readAutomationIndex?: () => botAuto.BotAutomationIndex
      gitEvidenceReuse?: WorkspaceCleanupGitEvidencePass
      repoOverride?: WorkspaceCleanupRepoOverride
      onlyWorktreeIds?: ReadonlySet<string>
    }
  ): Promise<DecidedCleanupWorkspace[]> {
    const { store, runtime, historyDirectory } = this.deps
    return runWithGitCause(RUNNER_GIT_CAUSE, undefined, () =>
      evaluateWorkspaceCleanupPass({
        store,
        runtime,
        historyDirectory,
        globalRules,
        now,
        reviewNow: () => Date.now(),
        ...options,
        signal: this.abort.signal
      })
    )
  }

  private async execute(
    trigger: WorkspaceCleanupRunTrigger,
    only?: WorkspaceCleanupScopedSelection
  ): Promise<WorkspaceCleanupRun> {
    const startedAt = Date.now()
    const rows: WorkspaceCleanupRunRow[] = []
    let error: string | undefined
    let [trRem, trKept]: [{ reason: string }[], bo.BotCleanupKeptRow[]] = [[], []]
    let trRes: bo.BotCleanupResultRow[] = []
    const { store, runtime } = this.deps
    let passRules = this.enabledRules
    const passAutomationIndex = botAuto.createPassBotAutomationIndex(store, runtime)
    try {
      const pass = only ? undefined : await this.progress.beginPass(trigger, startedAt)
      passRules = this.enabledRules
      // With no rule on every workspace is kept unwatched, so skip the Git reads behind that verdict.
      const decided =
        only || passRules.size > 0
          ? await this.evaluate(this.globalRules(), startedAt, {
              readAutomationIndex: passAutomationIndex.read,
              gitEvidenceReuse: pass,
              onlyWorktreeIds: only?.ids
            })
          : []
      const { keptRows, keptIds, removals } = partitionDecidedWorkspaceCleanups(
        only ? filterScopedCleanupDecided(decided, only) : decided
      )
      ;[trRem, trKept] = [removals, keptRows]
      rows.push(...keptRows)
      pass?.commit(keptIds)
      await measureRemovalSizes(removals, this.abort.signal)
      // Nested checkouts first, so a parent's removal never sweeps a child it did not re-check.
      removals.sort((a, b) => b.ref.path.length - a.ref.path.length)
      const removalResults = await runWithGitCause(RUNNER_GIT_CAUSE, undefined, () =>
        removeWorkspacesForCleanup({
          ...this.deps,
          globalRules: () => this.globalRules(),
          removals,
          now: () => Date.now(),
          readAutomationIndex: passAutomationIndex.read,
          expectedBranches: only?.expectedBranches,
          unattended: !only && trigger !== 'run-now' && trigger !== 'cli',
          signal: this.abort.signal
        })
      )
      for (const { ref, reason, outcome } of (trRes = removalResults)) {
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
    const scope = () => bo.hasBotCleanupScope(store, passRules)
    this.trackBotCleanup(trigger, only, trRem, trRes, !!error, stopped, trKept, scope)
    // After removals, so this run's deleted workspaces are gone from disk; a rule failure doesn't block it.
    const sweep = stopped || only ? {} : await this.chatHistory.sweepIfDue(trigger, startedAt)
    const run = summarizeWorkspaceCleanupRun({
      id: randomUUID(),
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
      }
      // Clear `current` atomically before notifying so no late `report()` can return `running: true` without a finish event.
      const shouldNotify = (await this.recordRun(run, rows)) || this.runGate.reportedRunning
      this.runGate.current = null
      this.runGate.reportedRunning = false
      if (shouldNotify) {
        const { rows: _rows, ...summary } = run
        this.deps.runtime.parts.events.notifyWorkspaceCleanupRunFinished(summary)
      }
    }
    return run
  }
}
