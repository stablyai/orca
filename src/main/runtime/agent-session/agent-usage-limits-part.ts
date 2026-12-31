import { getManagedAccountDisplayName } from '#shared/agent-accounts/managed-account-display-names'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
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
import { hostSelectionId } from '../../providers/accounts/host-account-mutation-queue'
import { createSupersededRunCheck } from '../../native-chat/agent-session-wire/recovery/superseded-scheduled-automation-sessions'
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
      isSwitchingEnabled: (agent) => isAutomaticSwitchingOn(host.store?.getSettings(), agent),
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
    return (this.cachedAutomaticSwitch ??= createAutomaticSwitch(
      this.deps,
      this.paneMoves,
      (provider) => this.terminalUsageLimit.clearPendingOnward(provider)
    ))
  }

  noteAutomaticSwitchPtyExited(ptyId: string): void {
    this.terminalUsageLimit.notePtyExited(ptyId)
    this.cachedAutomaticSwitch?.paneMover.notePtyExited(ptyId)
  }

  readonly reconcileHydratedTerminalLimit = (paneKey: string): void =>
    this.terminalUsageLimit.reconcileHydratedPane(paneKey)

  usageLimitAutoContinueHostDeps(): ReturnType<AgentUsageLimits['usageLimitAutoContinueHostDeps']> {
    const { host, ptyHost } = this.deps
    const { adapters, accountSources, recovery } = this.getAutomaticSwitchRuntime()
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
      isSupersededRun: createSupersededRunCheck(() => host.store?.getAutomationRunsSnapshot()),
      automaticSwitchAdapters: adapters,
      ...accountSources,
      pickedAccountLabel: (provider, saved) => {
        if (provider !== 'claude' && provider !== 'codex') {
          return saved === undefined ? undefined : accountSources.accountLabel(provider, saved)
        }
        const settings = host.requireStore().getSettings()
        const id = hostSelectionId(provider, settings)
        const accounts =
          provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
        const label =
          id === null
            ? undefined
            : (getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, id) ??
              accounts?.find((account) => account.id === id)?.email)
        return label ? { label } : undefined
      }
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
