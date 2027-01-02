import type { AgentStatus } from '#shared/agent-status/title/agent-title-core'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { isPtyActivelyTyping } from './terminal-delivery-hold'
import type { PtyInputHold } from './terminal-delivery-hold'
import { isClaudeDialogHoldingPane, USER_INPUT_HOLD_CAP_MS } from './claude-open-dialog-hold'
import { showsOpenClaudeMenu } from './claude-open-menu'
import { showsClaudeDictation } from './claude-voice-dictation'
import { showsOpenCodexMenu } from './codex-open-menu'
import { isCodexInputElsewhere } from './codex-input-focus'
import { isCodexAsyncQuestionOpen } from '../../session-lifecycle/projection/codex-async-question-title-hold'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { selectFreshExplicitAgentStatusRow } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { TerminalScreens } from '../output/terminal-screens'
import type { PtyPaneKeys } from '../identity/pty-pane-keys'
import type { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import type { PtyHookRows } from '../query/pty-hook-rows'
import type { TrustedTerminalScreens } from '../output/trusted-terminal-screens'
import type { AntigravityMailGuard } from './antigravity-mail-guard'
import type { ExactAgentName } from './launched-agent-foreground'
import type { OpenAgentEditors } from './open-agent-editors'

type TerminalInputHoldsHost = {
  getRecipientAgent(ptyId: string): TerminalAgent | null
  /** An approval someone still has to answer, for this pane or, with no key, for any. */
  hasOpenApproval(paneKey?: string): boolean
  getRespawnedAt(ptyId: string): number | undefined
  getLastAgentStatus(ptyId: string): AgentStatus | null
  editors: OpenAgentEditors
}

/** What a terminal shows that typed input would answer: an approval, a dialog or an open subagent. */
export class TerminalInputHolds {
  /** Terminals whose worker Orca is stopping: mail typed now would start its next turn. */
  private readonly workerStopPtyIds = new Set<string>()

  constructor(
    private readonly host: TerminalInputHoldsHost,
    private readonly paneKeys: PtyPaneKeys,
    private readonly hookRows: PtyHookRows,
    private readonly screens: TerminalScreens,
    private readonly trustedScreens: TrustedTerminalScreens,
    private readonly mailGuard: AntigravityMailGuard,
    private readonly runFacts: TerminalRunFactsRegister
  ) {}

  isAwaitingUserInput(ptyId: string): boolean {
    const agent = this.host.getRecipientAgent(ptyId)
    return (
      this.hasOpenApproval(ptyId) ||
      this.isClaudeDialogOpen(ptyId, agent) ||
      this.mailGuard.isAwaitingUserInput(ptyId, agent)
    )
  }

  beginWorkerStop(ptyId: string): void {
    this.workerStopPtyIds.add(ptyId)
  }

  /** False when the terminal's exit already ended the hold. */
  endWorkerStop(ptyId: string): boolean {
    return this.workerStopPtyIds.delete(ptyId)
  }

  /** Single-pass delivery input hold: O(1) worker-stop and approval holds, Claude dialog, Codex question,
   *  Claude or Codex menu, Claude subagent view or dictation, an editor as last read, or fail-closed agy signal/screen. */
  readForDelivery(ptyId: string, agent: TerminalAgent | null): PtyInputHold {
    if (this.workerStopPtyIds.has(ptyId)) {
      return 'stopping'
    }
    if (
      this.hasOpenApproval(ptyId) ||
      this.isClaudeDialogOpen(ptyId, agent) ||
      this.isCodexQuestionOpen(ptyId, agent) ||
      this.isMenuOpen(ptyId, agent)
    ) {
      return 'prompt'
    }
    if (this.isClaudeSubagentOpen(ptyId, agent)) {
      return 'open-subagent'
    }
    if (this.isClaudeDictating(ptyId, agent)) {
      return 'dictation'
    }
    if (this.isCodexInputElsewhere(ptyId, agent) || this.host.editors.isOpen(ptyId)) {
      return 'overlay'
    }
    return this.mailGuard.readDeliveryScreenHold(ptyId, agent)
  }

  /** What Pi's own extension said of its input box. It reports each change, so a live row's age does not matter. */
  readReportedDraft(ptyId: string, agent: TerminalAgent | null): boolean | undefined {
    const join = agent === 'pi' ? this.hookRows.read(ptyId) : null
    const row = join && selectFreshExplicitAgentStatusRow(join, { ignoreStaleness: true })
    return row?.agentType === 'pi' ? row.composerDraft : undefined
  }

  /** Whether a menu, transcript, subagent or side view would take typed text in place of the input box. */
  async readInputCovered(ptyId: string): Promise<boolean> {
    const agent = this.host.getRecipientAgent(ptyId)
    if (agent === 'claude') {
      await this.trustedScreens.catchUp(ptyId)
    }
    return (
      this.isMenuOpen(ptyId, agent) ||
      this.isClaudeSubagentOpen(ptyId, agent) ||
      this.isCodexInputElsewhere(ptyId, agent)
    )
  }

  /** Whether the pane's agent waits for an editor a person opened from it, for its prompt or another file. */
  async readEditorOpen(ptyId: string, front?: ExactAgentName): Promise<boolean> {
    return (
      this.host.getRecipientAgent(ptyId) !== null && (await this.host.editors.read(ptyId, front))
    )
  }

  blocksMail(ptyId: string): boolean {
    return this.readForDelivery(ptyId, this.host.getRecipientAgent(ptyId)) !== null
  }

  canResumeDeferredEnter(ptyId: string): boolean {
    return !this.blocksMail(ptyId) && !isPtyActivelyTyping(this.runFacts, ptyId)
  }

  async prepareScreenBeforeEnter(ptyId: string, options?: { deferred?: boolean }): Promise<void> {
    if (options?.deferred) {
      // The editor may have opened over a notice still waiting for its Enter.
      await this.readEditorOpen(ptyId)
    }
    if (
      !this.isAwaitingUserInput(ptyId) &&
      (options?.deferred === true ||
        this.mailGuard.isTarget(ptyId) ||
        this.host.getRecipientAgent(ptyId) === 'claude')
    ) {
      await this.trustedScreens.catchUp(ptyId)
    }
  }

  private hasOpenApproval(ptyId: string): boolean {
    if (!this.host.hasOpenApproval()) {
      return false
    }
    return [...this.paneKeys.collectWithRaw(ptyId)].some((key) => this.host.hasOpenApproval(key))
  }

  private isClaudeDialogOpen(ptyId: string, agent: TerminalAgent | null): boolean {
    const join = this.hookRows.read(ptyId)
    return isClaudeDialogHoldingPane({
      row: join ? selectFreshExplicitAgentStatusRow(join, { ignoreStaleness: true }) : null,
      respawnedAt: this.host.getRespawnedAt(ptyId),
      readScreenLines: () => this.screens.readLines(ptyId),
      readTrustedScreenLines: () =>
        agent === 'claude' ? (this.trustedScreens.read(ptyId)?.lines ?? null) : null
    })
  }

  /** Any prompt dismisses Codex's async question, or answers it in its chooser. It waits until answered
   *  or the turn ends, which rests the title, so a row of any age holds under a working one. */
  private isCodexQuestionOpen(ptyId: string, agent: TerminalAgent | null): boolean {
    if (agent !== 'codex' || this.host.getLastAgentStatus(ptyId) !== 'working') {
      return false
    }
    const row = this.currentHookRow(ptyId)
    return !!row && isCodexAsyncQuestionOpen(row)
  }

  private currentHookRow(ptyId: string) {
    const join = this.hookRows.read(ptyId)
    const row = join && selectFreshExplicitAgentStatusRow(join, { ignoreStaleness: true })
    return row && row.receivedAt >= (this.host.getRespawnedAt(ptyId) ?? -1) ? row : null
  }

  private isMenuOpen(ptyId: string, agent: TerminalAgent | null): boolean {
    return agent === 'claude'
      ? showsOpenClaudeMenu(this.readClaudeScreen(ptyId))
      : this.isCodexMenuOpenAtRest(ptyId, agent)
  }

  private readClaudeScreen(ptyId: string) {
    return this.screens.readRuled(ptyId) ?? this.trustedScreens.read(ptyId)
  }

  /** Why the cap: Claude stops a recording after ten minutes. An older indicator is stuck. */
  private isClaudeDictating(ptyId: string, agent: TerminalAgent | null): boolean {
    if (agent !== 'claude' || !showsClaudeDictation(this.readClaudeScreen(ptyId)?.lines ?? [])) {
      return false
    }
    const startedBy = this.runFacts.readLastTypedInputAt(ptyId)
    return startedBy === null || Date.now() - startedBy <= USER_INPUT_HOLD_CAP_MS
  }

  /** An idle status, restored ones too, says nothing of a menu opened since the turn ended. */
  private isCodexMenuOpenAtRest(ptyId: string, agent: TerminalAgent | null): boolean {
    return (
      agent === 'codex' &&
      this.host.getLastAgentStatus(ptyId) === 'idle' &&
      showsOpenCodexMenu(this.screens.readCaughtUpRuled(ptyId))
    )
  }

  /** A wrapper can hide Codex from the process list. Its hook may veto typing, never authorize it. */
  private isCodexInputElsewhere(ptyId: string, agent: TerminalAgent | null): boolean {
    const codex =
      agent === 'codex' || (agent === null && this.currentHookRow(ptyId)?.agentType === 'codex')
    return codex && isCodexInputElsewhere(this.screens, ptyId)
  }

  /** Typed wake lines would land in the Claude subagent transcript its agent-view plugin shows. */
  private isClaudeSubagentOpen(ptyId: string, agent: TerminalAgent | null): boolean {
    return (
      agent === 'claude' &&
      agentHookServer.claudeSubagentInView(this.paneKeys.collectWithRaw(ptyId))
    )
  }
}
