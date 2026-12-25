import { OrcaRuntimeWithCreatePtyHeadlessTerminalState } from './headless-terminal-state'
import { readScreenClearingBlockedTail } from '../wait/blocked-tail-screen-clear'
import { TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS } from '../wait/terminal-interactive-probe-budget'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { isClaudeDialogHoldingPane, showsAgentDialog } from '../wait/claude-open-dialog-hold'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { detectTerminalWaitBlockedReason } from '../wait/terminal-wait-detection'
import { selectFreshExplicitAgentStatusRow } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeTerminalRowMetadata } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  evaluateAntigravityDeliveryScreenHold,
  hasAntigravityInteractiveSignalHold,
  isAntigravityConfirmedPermissionScreen,
  isAntigravityMailGuardTarget,
  type AntigravityDeliveryScreenHold
} from '../wait/antigravity-mail-screen-guard'
import { providerVisibleScreenHasComposerDraft } from '../input/agent-composer-draft-reader'
import {
  agentComposerHoldsUnsentText,
  providerScreenHoldsUnsentText
} from '../input/agent-composer-unsent-text'

export type TrustedTerminalScreen = {
  lines: readonly string[]
  tailRows?: readonly RuntimeTerminalRowMetadata[]
}

/** A permission dialog open when the runtime went down is still open after reattach, since no input reached
 *  the pane meanwhile (#35962); its restored hook row stands until a current screen rules the dialog out. */
export abstract class OrcaRuntimeWithRestoredAgentDialogScreen extends OrcaRuntimeWithCreatePtyHeadlessTerminalState {
  /** The caught-up screen when it proves the tail's blocked text was erased in place (#24187, #55072). */
  protected readScreenClearingBlockedTailForPty(ptyId: string, tailText: string): string | null {
    return readScreenClearingBlockedTail({
      agent: () => this.getPaneAgentForTuiIdle(ptyId),
      readScreen: () => this.terminalScreens.readCaughtUpRuled(ptyId),
      tailText,
      clearStamp: () => this.waitBlockedChecks.clearStamp(ptyId)
    })
  }

  private readonly deliveryProviderCaptureInFlight = new Set<string>()
  protected abstract collectPaneKeysForPty(ptyId: string): Set<string>
  protected abstract getExistingTerminalHandlesForPtyId(ptyId: string): string[]
  protected abstract getMailRecipientAgent(ptyId: string): TerminalAgent | null

  /** Hook rows for every pane key and handle the PTY answers to. A given handle (the prompt guard's) also reads its
   *  public rows, including the pane the hook server indexed it under, which a moved pane no longer names. */
  protected readHookRowJoinForPty(
    ptyId: string,
    handle?: string
  ): {
    handles: string[]
    paneKeys: Set<string>
    hookRows: readonly AgentStatusIpcPayload[]
  } | null {
    const pty = this.ptysById.get(ptyId)
    if (!pty && !handle) {
      return null
    }
    const paneKeys = this.collectPaneKeysForPtyWithRaw(ptyId)
    const handles = this.getExistingTerminalHandlesForPtyId(ptyId)
    const handlePaneKey = handle ? this.getPaneKeyForTerminalHandle(handle) : null
    if (handlePaneKey) {
      paneKeys.add(handlePaneKey)
    }
    if (handle && !handles.includes(handle)) {
      handles.push(handle)
    }
    const handleRows = handle ? this.publicPaneStatusFn?.(handlePaneKey ?? '', handle) : undefined
    const readPane = this.getAgentStatusSnapshotForPaneFn
    const paneRows = readPane
      ? [
          ...new Set(
            [...paneKeys].flatMap((key) =>
              handleRows && key === handlePaneKey ? [] : readPane(key)
            )
          )
        ]
      : this.getAgentStatusSnapshotFn?.()
    if (!paneRows && !handleRows) {
      return null
    }
    return { handles, paneKeys, hookRows: [...(paneRows ?? []), ...(handleRows ?? [])] }
  }

  /** The caught-up whole screen available without provider I/O; null when partial, lagging, or uncached.
   *  A provider-preferred grid may hold only the bytes since reattach, so there only the provider's frame counts. */
  protected readCurrentTrustedScreen(ptyId: string): TrustedTerminalScreen | null {
    return this.providerSnapshotPreferredPtys.has(ptyId)
      ? this.terminalScreens.currentProviderFrame(ptyId)
      : this.terminalScreens.readCaughtUpRuled(ptyId)
  }

  protected isClaudeDialogHoldingPty(ptyId: string, agent: TerminalAgent | null): boolean {
    const join = this.readHookRowJoinForPty(ptyId)
    return isClaudeDialogHoldingPane({
      row: join ? selectFreshExplicitAgentStatusRow(join, { ignoreStaleness: true }) : null,
      respawnedAt: this.agentPromptLifecycles.explicitStatusFloor(ptyId),
      readScreenLines: () => this.terminalScreens.readLines(ptyId),
      readTrustedScreenLines: () =>
        agent === 'claude' ? (this.readCurrentTrustedScreen(ptyId)?.lines ?? null) : null
    })
  }

  /** Typed wake lines would land in the Claude subagent transcript its agent-view plugin shows. */
  protected isClaudeOpenSubagentHoldingPty(ptyId: string, agent: TerminalAgent | null): boolean {
    return (
      agent === 'claude' &&
      agentHookServer.claudeSubagentInView(this.collectPaneKeysForPtyWithRaw(ptyId))
    )
  }

  /** collectPaneKeysForPty plus the PTY's raw pane key, which it drops when unparseable. */
  protected collectPaneKeysForPtyWithRaw(ptyId: string): Set<string> {
    const paneKeys = this.collectPaneKeysForPty(ptyId)
    const ptyPaneKey = this.paneOfPty(this.ptysById.get(ptyId)).paneKey
    if (ptyPaneKey) {
      paneKeys.add(ptyPaneKey)
    }
    return paneKeys
  }

  /** Bounded async catch-up of the trusted screen before sending a sensitive keystroke like Enter.
   *  Never uses readVisible's primary-screen empty fallback on provider-preferred PTYs. */
  protected async catchUpTrustedScreen(ptyId: string): Promise<void> {
    if (!this.providerSnapshotPreferredPtys.has(ptyId)) {
      const state = this.headlessTerminals.get(ptyId)
      if (
        state &&
        (state.outputSequence < this.getPtyOutputSequence(ptyId) ||
          this.headlessHydrationState.get(ptyId) === 'pending')
      ) {
        await withTimeout(
          state.writeChain.then(
            () => true,
            () => false
          ),
          TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS,
          false
        )
      }
      return
    }
    if (!this.terminalScreens.currentProviderFrame(ptyId)) {
      await withTimeout(
        this.terminalScreens.captureProviderFrame(ptyId),
        TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS,
        null
      )
    }
  }

  /** Coalesced, non-blocking provider frame capture when waiting delivery is held on a reattached pane. */
  protected requestDeliveryProviderScreen(ptyId: string, onLanded: () => void): void {
    if (
      !this.isAntigravityMailGuardTarget(ptyId) ||
      !this.providerSnapshotPreferredPtys.has(ptyId) ||
      this.terminalScreens.currentProviderFrame(ptyId) ||
      this.deliveryProviderCaptureInFlight.has(ptyId)
    ) {
      return
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    this.deliveryProviderCaptureInFlight.add(ptyId)
    void this.terminalScreens
      .captureProviderFrame(ptyId)
      .then((frame) => {
        if (frame && this.getPtyLifecycleGeneration(ptyId) === generation) {
          onLanded()
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.deliveryProviderCaptureInFlight.delete(ptyId)
      })
  }

  protected isAntigravityMailGuardTarget(
    ptyId: string,
    agent = this.getMailRecipientAgent(ptyId)
  ): boolean {
    const pty = this.ptysById.get(ptyId)
    return (
      !!pty &&
      isAntigravityMailGuardTarget({
        paneAgent: isTuiAgent(agent) ? agent : null,
        foregroundAgent: pty.foregroundAgent,
        title: pty.lastOscTitle ?? this.terminalTitles.display(ptyId)
      })
    )
  }

  protected isAntigravityAwaitingUserInput(ptyId: string, agent: TerminalAgent | null): boolean {
    return (
      this.isAntigravityMailGuardTarget(ptyId, agent) &&
      (this.hasAntigravitySignalHold(ptyId) ||
        isAntigravityConfirmedPermissionScreen(this.readCurrentTrustedScreen(ptyId)))
    )
  }

  private hasAntigravitySignalHold(ptyId: string): boolean {
    return hasAntigravityInteractiveSignalHold({
      pty: this.ptysById.get(ptyId),
      getHookJoin: () => this.readHookRowJoinForPty(ptyId),
      respawnedAt: this.agentPromptLifecycles.explicitStatusFloor(ptyId)
    })
  }

  protected readAntigravityDeliveryScreenHold(
    ptyId: string,
    agent: TerminalAgent | null
  ): AntigravityDeliveryScreenHold {
    if (!this.isAntigravityMailGuardTarget(ptyId, agent)) {
      return null
    }
    if (this.hasAntigravitySignalHold(ptyId)) {
      return 'prompt'
    }
    return evaluateAntigravityDeliveryScreenHold({
      screen: this.readCurrentTrustedScreen(ptyId),
      providerSnapshotPreferred: this.providerSnapshotPreferredPtys.has(ptyId),
      hydrationPending: this.headlessHydrationState.get(ptyId) === 'pending'
    })
  }

  protected providerScreenHasComposerDraft(ptyId: string, agent: TerminalAgent | null): boolean {
    if (!this.providerSnapshotPreferredPtys.has(ptyId)) {
      return false
    }
    const isAntigravity = this.isAntigravityMailGuardTarget(ptyId, agent)
    return providerVisibleScreenHasComposerDraft(
      this.terminalScreens.currentProviderFrame(ptyId),
      isAntigravity,
      isAntigravity || this.terminalRunFacts.readLastDrivingInputAt(ptyId) !== null
    )
  }

  /** Whether a restart would discard text the person typed; null when no current screen can tell. */
  private readUnsentTextNow(ptyId: string): boolean | null {
    const isAntigravity = this.isAntigravityMailGuardTarget(ptyId)
    if (this.providerSnapshotPreferredPtys.has(ptyId) || !this.headlessTerminals.has(ptyId)) {
      return providerScreenHoldsUnsentText(
        this.terminalScreens.currentProviderFrame(ptyId),
        isAntigravity
      )
    }
    const state = this.terminalScreens.wholeModel(ptyId)
    if (
      !state ||
      state.unrepaintedReflowGrid !== undefined ||
      state.outputSequence < this.getPtyOutputSequence(ptyId) ||
      state.emulator.isSynchronizedOutput
    ) {
      return null
    }
    return agentComposerHoldsUnsentText(
      state.emulator.getCursorLineContext(),
      isAntigravity ? 'antigravity' : this.getPaneTerminalAgent(ptyId)
    )
  }

  /** Unsent text shown right now; false while the screen is behind its output. */
  composerHoldsUnsentText(ptyId: string): boolean {
    return this.readUnsentTextNow(ptyId) === true
  }

  /** `readUnsentTextNow` once the screen has caught up with its output. */
  async readUnsentText(ptyId: string): Promise<boolean | null> {
    try {
      await this.catchUpTrustedScreen(ptyId)
      // Why: after a relaunch only the provider has the screen of a terminal nothing has shown yet.
      if (!this.headlessTerminals.has(ptyId) && this.readUnsentTextNow(ptyId) === null) {
        await this.terminalScreens.captureProviderFrame(ptyId)
      }
      return this.readUnsentTextNow(ptyId)
    } catch {
      return null
    }
  }

  private readCurrentDialogScreenWithoutRead(ptyId: string): readonly string[] | null {
    return this.readCurrentTrustedScreen(ptyId)?.lines ?? null
  }

  /** Only a caught-up screen painted without any dialog rules one out; a blank grid may be a seed in flight.
   *  Once ruled out it stays out: later output (a prompt's own echo) outdates the frame, not the answer. */
  protected screenMayHoldAgentDialog(ptyId: string): boolean {
    if (!this.restoredAgentDialogRuledOutPtys.has(ptyId)) {
      this.ruleOutRestoredAgentDialog(ptyId, this.readCurrentDialogScreenWithoutRead(ptyId))
    }
    return !this.restoredAgentDialogRuledOutPtys.has(ptyId)
  }

  /** Reads the screen a restored permission wait stands on (#35962); undefined when none stands. */
  protected refreshRestoredWait(handle: string, ptyId: string): Promise<void> | undefined {
    const join = this.readHookRowJoinForPty(ptyId, handle)
    const row = join
      ? selectFreshExplicitAgentStatusRow({
          ...join,
          screenMayHoldDialog: () => this.screenMayHoldAgentDialog(ptyId)
        })
      : null
    return row?.restoredUnconfirmed === true
      ? this.refreshRestoredAgentDialogScreen(ptyId)
      : undefined
  }

  /** Reads a screen no current frame covers, for an async boundary about to judge a restored wait. */
  private async refreshRestoredAgentDialogScreen(ptyId: string): Promise<void> {
    if (this.restoredAgentDialogRuledOutPtys.has(ptyId)) {
      return
    }
    if (!this.providerSnapshotPreferredPtys.has(ptyId)) {
      this.ruleOutRestoredAgentDialog(
        ptyId,
        (await this.readCurrentTerminalWaitScreen(ptyId))?.lines
      )
      return
    }
    if (!this.terminalScreens.currentProviderFrame(ptyId)) {
      await withTimeout(
        this.terminalScreens.captureProviderFrame(ptyId),
        TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS,
        null
      )
    }
    this.ruleOutRestoredAgentDialog(ptyId, this.readCurrentDialogScreenWithoutRead(ptyId))
  }

  private ruleOutRestoredAgentDialog(ptyId: string, lines: readonly string[] | null | undefined) {
    if (
      lines?.some((line) => line.trim() !== '') &&
      !showsAgentDialog(lines) &&
      detectTerminalWaitBlockedReason(lines.join('\n')) === null
    ) {
      this.restoredAgentDialogRuledOutPtys.add(ptyId)
    }
  }
}
