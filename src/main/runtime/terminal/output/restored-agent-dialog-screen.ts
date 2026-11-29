import { OrcaRuntimeWithHeadlessTerminalScreenObservers } from './headless-terminal-screen-observers'
import { TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS } from '../wait/terminal-interactive-probe-budget'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { showsClaudeDialog } from '../wait/claude-open-dialog-hold'
import { detectTerminalWaitBlockedReason } from '../wait/terminal-wait-detection'
import { selectFreshExplicitAgentStatusRow } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

/** A permission dialog open when the runtime went down is still open after reattach, since no input reached
 *  the pane meanwhile (#35962); its restored hook row stands until a current screen rules the dialog out. */
export abstract class OrcaRuntimeWithRestoredAgentDialogScreen extends OrcaRuntimeWithHeadlessTerminalScreenObservers {
  protected abstract collectPaneKeysForPty(ptyId: string): Set<string>
  protected abstract getExistingTerminalHandlesForPtyId(ptyId: string): string[]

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
    const paneKeys = this.collectPaneKeysForPty(ptyId)
    const ptyPaneKey = this.paneOfPty(pty).paneKey
    if (ptyPaneKey) {
      paneKeys.add(ptyPaneKey)
    }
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

  /** The screen that can rule a restored dialog out right now without provider I/O; null when only a read can tell.
   *  A provider-preferred grid may hold only the bytes since reattach, so there only the provider's frame counts. */
  private readCurrentDialogScreenWithoutRead(ptyId: string): readonly string[] | null {
    return this.providerSnapshotPreferredPtys.has(ptyId)
      ? (this.readCurrentProviderVisibleState(ptyId)?.lines ?? null)
      : (this.readCaughtUpRuledScreen(ptyId)?.lines ?? null)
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
    if (!this.readCurrentProviderVisibleState(ptyId)) {
      await withTimeout(
        this.captureProviderVisibleState(ptyId),
        TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS,
        null
      )
    }
    this.ruleOutRestoredAgentDialog(ptyId, this.readCurrentDialogScreenWithoutRead(ptyId))
  }

  private ruleOutRestoredAgentDialog(ptyId: string, lines: readonly string[] | null | undefined) {
    if (
      lines?.some((line) => line.trim() !== '') &&
      !showsClaudeDialog(lines) &&
      detectTerminalWaitBlockedReason(lines.join('\n')) === null
    ) {
      this.restoredAgentDialogRuledOutPtys.add(ptyId)
    }
  }
}
