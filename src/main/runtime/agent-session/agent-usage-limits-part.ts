import type { ClaudeHostSelectionChange } from '#shared/agent-accounts/claude/claude-pane-account-folder'
import type {
  ClaudeAccountSelectionChange,
  ClaudeHostRunningSessionsMove
} from '#shared/agent-accounts/managed-account-types'
import type {
  AutomaticWorkResumeOutcome,
  AutomaticWorkResumePreview,
  AutomaticWorkStatusOutcome
} from '#shared/terminal/pty/admission/spawn-admission-contract'
import { createSupersededRunCheck } from '../../native-chat/agent-session-wire/recovery/superseded-scheduled-automation-sessions'
import { resolveStructuredWorkerIdentityForSession } from '../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { canonicalOrcaSessionId } from '../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { observeWithheldRestartContinue } from '../orchestration/workers/turn-stops/unconfirmed-worker-start'
import type {
  AntigravityHostSwitch,
  AntigravityUnheldTerminalsMove
} from '../session-lifecycle/projection/antigravity-running-pane-move-types'
import type { McpStaleTerminals } from '../session-lifecycle/projection/mcp-stale-terminal-restart'
import { TerminalUsageLimit } from '../terminal/recovery/terminal-usage-limit'
import type { AgentUsageLimits, AgentUsageLimitsDeps } from './agent-usage-limits-contract'
import { usageLimitAutoContinueSwitchDeps } from './installation/usage-limit-account-usage'
import { createAccountPaneMoves, type AccountPaneMoves } from './usage-limits/account-pane-moves'
import { createAutomaticSwitch, type AutomaticSwitch } from './usage-limits/automatic-switch'

export class AgentUsageLimitsPart implements AgentUsageLimits {
  readonly antigravityPaneMoves: AgentUsageLimits['antigravityPaneMoves']
  readonly mcpStaleTerminals: McpStaleTerminals
  readonly terminalUsageLimit: TerminalUsageLimit

  private readonly paneMoves: AccountPaneMoves
  /** Built on first use: it reads the store, which some runtimes never have. */
  private cachedAutomaticSwitch?: AutomaticSwitch

  constructor(private readonly deps: AgentUsageLimitsDeps) {
    const { host, agents, chatHost } = deps
    this.paneMoves = createAccountPaneMoves(deps)
    this.antigravityPaneMoves = this.paneMoves.antigravity
    this.mcpStaleTerminals = this.paneMoves.mcpStale
    this.terminalUsageLimit = new TerminalUsageLimit({
      runFacts: deps.records.terminalRunFacts,
      isSwitchingEnabled: () => host.store?.getSettings().automaticAccountSwitching === true,
      adapters: () => this.getAutomaticSwitchRuntime().adapters,
      paneMover: () => this.getAutomaticSwitchRuntime().paneMover,
      hostLaunchHome: (provider) => chatHost.resolveStructuredAgentAccountHome(provider, 'read'),
      readHookRow: (paneKey) => agents.agentTransitions.latestRow(paneKey),
      phaseOf: (paneKey) => agents.agentTransitions.phaseOf(paneKey),
      readCooldowns: (provider, now) =>
        this.getAutomaticSwitchRuntime().readCooldowns(provider, now),
      now: Date.now
    })
  }

  // Switching at a limit

  getAutomaticSwitchRuntime(): AutomaticSwitch {
    return (this.cachedAutomaticSwitch ??= createAutomaticSwitch(this.deps, this.paneMoves))
  }

  noteAutomaticSwitchPtyExited(ptyId: string): void {
    this.cachedAutomaticSwitch?.paneMover.notePtyExited(ptyId)
  }

  readonly reconcileHydratedTerminalLimit = (paneKey: string): void =>
    this.terminalUsageLimit.reconcileHydratedPane(paneKey)

  usageLimitAutoContinueHostDeps(): ReturnType<AgentUsageLimits['usageLimitAutoContinueHostDeps']> {
    const { host, ptyHost, orchestration } = this.deps
    const { adapters, accountSources, recovery } = this.getAutomaticSwitchRuntime()
    const baseSupersededRun = createSupersededRunCheck(() =>
      host.store?.getAutomationRunsSnapshot()
    )
    const isSupersededRun = (sessionId: string, turnEndedAt?: number): boolean => {
      if (baseSupersededRun(sessionId, turnEndedAt)) {
        return true
      }
      const db = orchestration.openedDb
      if (!db) {
        return false
      }
      const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
      const dispatch =
        (worker && db.dispatchLookup.getActiveDispatchForTerminal(worker.handle, worker.paneKey)) ??
        (isOrcaSessionId(sessionId)
          ? db.dispatchLookup.getActiveDispatchForTerminal(
              formatOrcaSessionAddress(canonicalOrcaSessionId(sessionId))
            )
          : undefined)
      const candidateIds = new Set<string>()
      if (dispatch) {
        candidateIds.add(dispatch.id)
      }
      if (worker) {
        const latestForWorker = db.db
          .prepare(
            `SELECT id FROM dispatch_contexts
              WHERE assignee_handle = ?
              ORDER BY rowid DESC
              LIMIT 1`
          )
          .get(worker.handle)
        if (latestForWorker && typeof latestForWorker.id === 'string') {
          candidateIds.add(latestForWorker.id)
        }
      }
      for (const dispatchId of candidateIds) {
        const row = db.dispatches.getDispatchContextById(dispatchId)
        if (row?.capability_revoked_at) {
          return true
        }
        if (db.workerStops.isWorkerStopRequested(dispatchId)) {
          return true
        }
        if (db.workerRecoveries.hasBlockingRecoveryForDispatch(dispatchId)) {
          return true
        }
      }
      return false
    }
    return {
      ...usageLimitAutoContinueSwitchDeps(
        () => host.requireStore().getSettings(),
        () => host.accounts.usageRateLimits(),
        (patch) => host.requireStore().updateSettings?.(patch),
        recovery.options
      ),
      isAccountSwitchingEnabled: () => true,
      subscribe: (changed) => host.requireStore().onSettingsChanged?.(changed) ?? (() => {}),
      isWorkspaceAsleep: (...workspace) => ptyHost.terminalLeases.isSleepHeld(...workspace),
      isSupersededRun,
      automaticSwitchAdapters: adapters,
      ...accountSources
    }
  }

  // Panes on an account someone chose

  onClaudeAccountSelected(
    change: ClaudeAccountSelectionChange
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.paneMoves.claudeSwitchNotices.onAccountSelected(change)
  }

  moveRunningClaudePanes(
    change: ClaudeHostSelectionChange,
    heldPtyIds?: ReadonlySet<string>
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.paneMoves.claude.move(change, heldPtyIds)
  }

  onAntigravityAccountSwitched(
    change: AntigravityHostSwitch
  ): ReturnType<AgentUsageLimits['antigravityPaneMoves']['move']> {
    return this.antigravityPaneMoves.move(change)
  }

  moveUnheldAntigravityTerminals(
    move: AntigravityUnheldTerminalsMove
  ): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.antigravityPaneMoves.moveUnheld(move)
  }

  answerAntigravityAsk(accountId: string): Promise<ClaudeHostRunningSessionsMove | undefined> {
    return this.antigravityPaneMoves.answerAsk(accountId)
  }

  noteAntigravityTerminalLaunched(
    ptyId: string,
    account: string,
    conversationId: string | null = null
  ): void {
    this.antigravityPaneMoves.noteLaunched(ptyId, account, conversationId)
  }

  /** A moved worker was asked to go on and no turn began: its coordinator hears of it. */
  reportMoveContinuation(dispatchId: string, submitted: boolean): void {
    const db = this.deps.orchestration.getExistingOrchestrationDb()
    if (!db) {
      return
    }
    const detail = submitted
      ? 'Enter was sent, but no turn was observed.'
      : 'Orca could not submit the continuation.'
    observeWithheldRestartContinue(
      db,
      dispatchId,
      { evidence: { continuePrompt: true, lines: [detail] } },
      this.deps.workers.workerTurnStopReportDeps
    )
  }

  // Work the terminal host continues by itself

  async getAutomaticWorkStatus(): Promise<AutomaticWorkStatusOutcome> {
    return (await this.deps.ptyHost.ptyController?.getAutomaticWorkStatus?.()) ?? null
  }

  async resumeAutomaticWork(
    preview: AutomaticWorkResumePreview
  ): Promise<AutomaticWorkResumeOutcome> {
    return (await this.deps.ptyHost.ptyController?.resumeAutomaticWork?.(preview)) ?? null
  }
}
