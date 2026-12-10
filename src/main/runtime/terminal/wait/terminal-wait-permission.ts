import { OrcaRuntimeWithAgentPromptRequestCorrelation } from '../input/orca-runtime-agent-prompt-request-correlation'
import type { RuntimeTerminalAgentStatusSnapshot } from '../query/runtime-terminal-agent-status-query'
import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import type { RuntimeTerminalWaitBlockedReason } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  detectExplicitIdleStatusFromTitle,
  resolveAuthoritativeWaitPermission
} from './terminal-wait-detection'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  RuntimePtyWorktreeRecord,
  RuntimeVisibleTerminalState
} from '../records/runtime-terminal-state-records'
import { renewRuntimeMobileAgentStatusFromPtyTitle } from '../../session-lifecycle/projection/runtime-mobile-agent-status-projection'
import { getDisplayPromptLifecycle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { createTerminalInputReservation } from '../input/terminal-input-admission'
import type { RuntimeTerminalWriteOptions } from '../input/runtime-terminal-writer'
import type { WriteSettlement } from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { resolvePtyWriteHostPlatform } from '../input/pty-write-host-platform'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type { AgentPromptActivity } from '../input/agent-prompt-submission-verification'
import { hasExplicitIdleTitle } from './tui-idle-evidence'
import {
  readTuiIdleHookTurn,
  retainedTailIncludes,
  type TuiIdleHookTurn
} from './tui-idle-hook-lane'
import { selectFreshExplicitAgentStatusRow } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { isClaudeDialogHoldingPane } from './claude-open-dialog-hold'
import { isAntigravityConfirmedPermissionScreen } from './antigravity-mail-screen-guard'
import { isPtyActivelyTyping, type PtyDeliveryHold } from './terminal-delivery-hold'
import { isHeadlessScreenLagging } from './blocked-tail-screen-clear'

export type TerminalWaitPermissionInputs = ReturnType<
  OrcaRuntimeWithResolveAuthoritativeTerminalWaitPermission['getTerminalWaitPermissionInputs']
>

export type TerminalWaitStatusEvidence = Parameters<
  OrcaRuntimeWithResolveAuthoritativeTerminalWaitPermission['resolveAuthoritativeTerminalWaitPermission']
>[1]

export type TerminalInteractiveWaitEvidence = {
  terminal: RuntimeTerminalAgentStatusSnapshot
  explicitStatus: TerminalWaitStatusEvidence
  promptReason: RuntimeTerminalWaitBlockedReason | null
  unconfirmed: boolean
}

export abstract class OrcaRuntimeWithResolveAuthoritativeTerminalWaitPermission extends OrcaRuntimeWithAgentPromptRequestCorrelation {
  readOpenCodeStartupPromptOwner(ptyId: string, incarnationId: string, launchToken: string) {
    const pty = this.ptysById.get(ptyId)
    if (!pty || pty.incarnationId !== incarnationId) {
      return null
    }
    // The runtime launch route admits identity immediately after low-level spawn returns.
    if (pty.launchToken === null && pty.launchAgent === null && pty.launchIncarnationId === null) {
      return 'pending' as const
    }
    if (
      pty.launchIncarnationId !== incarnationId ||
      pty.launchToken !== launchToken ||
      (pty.launchAgent !== 'opencode' && pty.launchAgent !== 'opencode2')
    ) {
      return null
    }
    return this.terminalRunFacts.read(ptyId, incarnationId)
  }

  /** Undefined when the pane changed or exited during a screen read; the caller then has no answer. */
  protected readTerminalInteractiveWaitEvidence(
    handle: string,
    ptyId: string,
    paneAgent: TerminalAgent | null = this.getPaneAgentForTuiIdle(ptyId)
  ): TerminalInteractiveWaitEvidence | Promise<TerminalInteractiveWaitEvidence | undefined> {
    const readScreen =
      this.headlessTerminals.has(ptyId) && /^(claude|copilot|doubao)$/.test(paneAgent ?? '')
    const immediate = readScreen
      ? null
      : this.buildTerminalInteractiveWaitEvidence(handle, ptyId, 'not-read')
    if (
      immediate &&
      (!immediate.promptReason ||
        !isHeadlessScreenLagging(
          this.headlessTerminals.get(ptyId),
          this.getPtyOutputSequence(ptyId)
        ))
    ) {
      return immediate
    }
    return this.readCurrentTerminalWaitScreen(ptyId).then((screen) =>
      this.getTerminalAgentStatusPtyId(handle) !== ptyId || screen === undefined
        ? undefined
        : this.buildTerminalInteractiveWaitEvidence(handle, ptyId, readScreen ? screen : 'not-read')
    )
  }

  private buildTerminalInteractiveWaitEvidence(
    handle: string,
    ptyId: string,
    screen: RuntimeVisibleTerminalState | null | 'not-read'
  ): TerminalInteractiveWaitEvidence {
    const observed = screen !== null && screen !== 'not-read'
    // Why the rendered screen: Claude, Copilot and Doubao draw dialogs in place, so the raw tail can drop or retain stale rows; Doubao's live footer also sits below the cursor.
    const { terminal, lifecycle } = this.getTerminalWaitPermissionInputs(
      handle,
      ptyId,
      observed ? screen.lines.join('\n') : undefined
    )
    const explicitStatus = this.getFreshExplicitAgentStatusForHandle(handle, ptyId)
    const confirmedNonPermissionTitle =
      terminal.titleStatusIsLive &&
      (terminal.titleStatus === 'working' ||
        detectExplicitIdleStatusFromTitle(terminal.title ?? '') === 'idle')
    return {
      terminal,
      explicitStatus,
      promptReason: this.resolveAuthoritativeTerminalWaitPermission(
        terminal,
        explicitStatus,
        lifecycle,
        observed
      ),
      // A screen-rendered dialog could not be ruled out: no screen, no hook status, no live working/idle title.
      unconfirmed: screen === null && !explicitStatus && !confirmedNonPermissionTitle
    }
  }

  protected resolveAuthoritativeTerminalWaitPermission(
    terminal: RuntimeTerminalAgentStatusSnapshot,
    explicitStatus: { status: AgentStatus; updatedAt: number } | null,
    lifecycle: { status: AgentStatus | null; updatedAt: number } | null | undefined,
    observedOnScreen = false
  ): RuntimeTerminalWaitBlockedReason | null {
    return resolveAuthoritativeWaitPermission(terminal, explicitStatus, lifecycle, observedOnScreen)
  }

  /** Compare display-projected title and lifecycle together; mixing an echoed stale-working clear with native lifecycle can hide a later dialog. */
  protected getTerminalWaitPermissionInputs(
    handle: string,
    ptyId: string,
    waitTextOverride?: string
  ): {
    terminal: RuntimeTerminalAgentStatusSnapshot
    lifecycle: { status: AgentStatus | null; updatedAt: number } | null | undefined
  } {
    const clear = this.getPtyTitleDisplayClear(ptyId)
    const snapshot = this.terminalAgentStatus.getSnapshot(handle, ptyId, clear)
    return {
      terminal:
        waitTextOverride === undefined ? snapshot : { ...snapshot, waitText: waitTextOverride },
      lifecycle: getDisplayPromptLifecycle(this.agentPromptLifecycleByPtyId.get(ptyId), clear)
    }
  }

  /** The pane's main-agent turn from the hook server's store, for tui-idle's hook lane. */
  protected readTuiIdleHookTurnForPty(ptyId: string, agent: TuiAgent): TuiIdleHookTurn | null {
    const pty = this.ptysById.get(ptyId)
    const join = this.readHookRowJoinForPty(ptyId)
    if (!pty || !join) {
      return null
    }
    const { handles, paneKeys, hookRows } = join
    return readTuiIdleHookTurn({
      agent,
      handles,
      paneKeys,
      hookRows,
      connectionId: pty.connectionId,
      wslDistro: pty.wslDistro,
      launchToken: pty.launchToken,
      titleObservedAtEpochMs: pty.lastOscTitleEpochMs,
      hasExplicitIdleTitle: hasExplicitIdleTitle(pty),
      respawnedAt: this.agentPromptExplicitStatusFloorByPtyId.get(ptyId),
      lastInputAt: this.terminalRunFacts.readLastInputAt(ptyId),
      tailIncludes: (text) => retainedTailIncludes(pty.tailBuffer, pty.tailPartialLine, text),
      resolveBlockedText: (state, row) =>
        this.resolveTuiIdleHookBlockedText(ptyId, handles, state, row)
    })
  }

  protected hasOpenApproval(_paneKey?: string): boolean {
    return false
  }

  protected hasOpenApprovalForPty(ptyId: string): boolean {
    if (!this.hasOpenApproval()) {
      return false
    }
    for (const paneKey of this.collectPaneKeysForPty(ptyId)) {
      if (this.hasOpenApproval(paneKey)) {
        return true
      }
    }
    const ptyPaneKey = this.paneOfPty(this.ptysById.get(ptyId)).paneKey
    return Boolean(ptyPaneKey && this.hasOpenApproval(ptyPaneKey))
  }

  private isClaudeDialogHoldingPty(ptyId: string): boolean {
    const join = this.readHookRowJoinForPty(ptyId)
    return isClaudeDialogHoldingPane({
      row: join ? selectFreshExplicitAgentStatusRow(join) : null,
      respawnedAt: this.agentPromptExplicitStatusFloorByPtyId.get(ptyId),
      readScreenLines: () => this.readLiveTerminalScreenLines(ptyId)
    })
  }

  protected isPtyAwaitingUserInput(ptyId: string): boolean {
    if (this.hasOpenApprovalForPty(ptyId) || this.isClaudeDialogHoldingPty(ptyId)) {
      return true
    }
    return (
      this.isAntigravityMailGuardTarget(ptyId) &&
      isAntigravityConfirmedPermissionScreen(this.readCurrentTrustedScreen(ptyId))
    )
  }

  /** Single-pass delivery input hold: O(1) approval hold, Claude dialog, or fail-closed agy screen. */
  protected readPtyDeliveryInputHold(ptyId: string): Exclude<PtyDeliveryHold, 'draft'> {
    if (this.hasOpenApprovalForPty(ptyId) || this.isClaudeDialogHoldingPty(ptyId)) {
      return 'prompt'
    }
    return this.readAntigravityDeliveryScreenHold(ptyId)
  }

  protected isPtyBlockedForMailDelivery(ptyId: string): boolean {
    return this.readPtyDeliveryInputHold(ptyId) !== null
  }

  protected canResumeDeferredMailEnter(ptyId: string): boolean {
    return (
      !this.isPtyBlockedForMailDelivery(ptyId) && !isPtyActivelyTyping(this.terminalRunFacts, ptyId)
    )
  }

  protected async preparePtyScreenBeforeEnter(
    ptyId: string,
    options?: { deferred?: boolean }
  ): Promise<void> {
    if (
      !this.isPtyAwaitingUserInput(ptyId) &&
      (options?.deferred === true || this.isAntigravityMailGuardTarget(ptyId))
    ) {
      await this.catchUpTrustedScreen(ptyId)
    }
  }

  private resolveTuiIdleHookBlockedText(
    ptyId: string,
    handles: readonly string[],
    state: 'done' | 'working' | 'permission',
    row: AgentStatusIpcPayload
  ): RuntimeTerminalWaitBlockedReason | null {
    const handle = this.handleByPtyId.get(ptyId) ?? handles[0]
    if (!handle) {
      return null
    }
    try {
      return this.resolveAuthoritativeTerminalWaitPermission(
        this.getTerminalAgentStatusSnapshot(handle, ptyId),
        { status: state === 'done' ? 'idle' : state, updatedAt: row.receivedAt },
        this.agentPromptLifecycleByPtyId.get(ptyId)
      )
    } catch {
      // A handle that no longer targets this PTY has no text to judge.
      return null
    }
  }

  renewMobileAgentStatusFromPtyTitle(
    status: AgentStatusEntry | null,
    pty: RuntimePtyWorktreeRecord | null,
    options: { preserveQuestionUnderShellTitle?: boolean } = {}
  ): AgentStatusEntry | null {
    return renewRuntimeMobileAgentStatusFromPtyTitle(status, pty, options)
  }

  protected writeTerminalAction(
    ptyId: string,
    action: { text?: string; enter?: boolean; interrupt?: boolean },
    payload: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    return this.terminalWriter.writeAction(ptyId, action, payload, {
      ...options,
      reserveWrite: createTerminalInputReservation(this, options.inputSource, options.reserveWrite)
    })
  }

  protected writeTerminalInputChunks(
    ptyId: string,
    text: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    return this.terminalWriter.writeChunks(ptyId, text, {
      ...options,
      reserveWrite: createTerminalInputReservation(this, options.inputSource, options.reserveWrite)
    })
  }

  protected getPtyWriteHostPlatform(ptyId: string): NodeJS.Platform {
    return resolvePtyWriteHostPlatform(this.ptysById.get(ptyId))
  }

  protected getPtyAgent(ptyId: string): TerminalAgent | null {
    const pty = this.ptysById.get(ptyId)
    return pty?.launchAgent ?? pty?.foregroundAgent ?? null
  }

  protected isAgentPromptPermissionBlocked(
    baseline: AgentPromptActivity,
    current: AgentPromptActivity
  ): boolean {
    return (
      current.status === 'permission' || current.permissionSequence > baseline.permissionSequence
    )
  }

  protected assertAgentPromptPermissionSafe(
    baseline: AgentPromptActivity,
    current: AgentPromptActivity
  ): void {
    if (this.isAgentPromptPermissionBlocked(baseline, current)) {
      throw new Error('agent_prompt_blocked')
    }
  }

  protected assertAgentPromptGeneration(ptyId: string, expected: number): void {
    if (this.getPtyLifecycleGeneration(ptyId) !== expected) {
      throw new Error('terminal_handle_stale')
    }
  }
}
