import { OrcaRuntimeWithVisibleSnapshotPreview } from './terminal-visible-state'
import { TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS } from '../wait/terminal-interactive-probe-budget'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { showsAgentDialog } from '../wait/claude-open-dialog-hold'
import { detectTerminalWaitBlockedReason } from '../wait/terminal-wait-detection'
import { selectFreshExplicitAgentStatusRow } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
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
import { readOmpComposerDraft } from '../../../../shared/terminal/input/omp-composer'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from './provider-snapshot-budget'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'

export type TrustedTerminalScreen = {
  lines: readonly string[]
  tailRows?: readonly RuntimeTerminalRowMetadata[]
}

/** A permission dialog open when the runtime went down is still open after reattach, since no input reached
 *  the pane meanwhile (#35962); its restored hook row stands until a current screen rules the dialog out. */
export abstract class OrcaRuntimeWithRestoredAgentDialogScreen extends OrcaRuntimeWithVisibleSnapshotPreview {
  private readonly deliveryProviderCaptureInFlight = new Set<string>()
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

  /** The caught-up whole screen available without provider I/O; null when partial, lagging, or uncached.
   *  A provider-preferred grid may hold only the bytes since reattach, so there only the provider's frame counts. */
  protected readCurrentTrustedScreen(ptyId: string): TrustedTerminalScreen | null {
    return this.providerSnapshotPreferredPtys.has(ptyId)
      ? this.readCurrentProviderVisibleState(ptyId)
      : this.readCaughtUpRuledScreen(ptyId)
  }

  /** Bounded async catch-up of the trusted screen before sending a sensitive keystroke like Enter.
   *  Never uses loadVisibleTerminalState's primary-screen empty fallback on provider-preferred PTYs. */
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
    if (!this.readCurrentProviderVisibleState(ptyId)) {
      await withTimeout(
        this.captureProviderVisibleState(ptyId),
        TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS,
        null
      )
    }
  }

  /** Coalesced, non-blocking provider frame capture when waiting delivery is held on a reattached pane. */
  protected requestDeliveryProviderScreen(ptyId: string, onLanded: () => void): void {
    if (
      (!this.isAntigravityMailGuardTarget(ptyId) && this.getPaneTerminalAgent(ptyId) !== 'omp') ||
      !this.providerSnapshotPreferredPtys.has(ptyId) ||
      this.readCurrentProviderVisibleState(ptyId) ||
      this.deliveryProviderCaptureInFlight.has(ptyId)
    ) {
      return
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    this.deliveryProviderCaptureInFlight.add(ptyId)
    void this.captureDeliveryScreen(ptyId, generation)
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

  private async captureDeliveryScreen(
    ptyId: string,
    generation: number
  ): Promise<RuntimeVisibleTerminalState | null> {
    const before = this.getPtyOutputSequence(ptyId)
    const frame = await this.captureProviderVisibleState(ptyId)
    if (
      frame ||
      this.getPtyOutputSequence(ptyId) === before ||
      this.getPtyLifecycleGeneration(ptyId) !== generation ||
      this.getPaneTerminalAgent(ptyId) !== 'omp'
    ) {
      return frame
    }
    // A busy turn can outpace every projection. Replay only a contiguous suffix on the same grid.
    const { ring, release } = this.retainPublishedTerminalOutput(ptyId)
    const epoch = ring.epoch
    try {
      const snapshot = await this.serializeProviderTerminalBuffer(
        ptyId,
        { scrollbackRows: 0 },
        { timeoutMs: VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS }
      )
      if (
        !snapshot?.data ||
        snapshot.alternateScreen ||
        this.providerSnapshotsWithLiveModeTransition.has(snapshot) ||
        this.getPtyLifecycleGeneration(ptyId) !== generation
      ) {
        return null
      }
      const { cols, rows, seq } = snapshot
      const emulator = new HeadlessEmulator({ cols, rows, scrollback: 0 })
      try {
        await emulator.write(snapshot.data + (snapshot.pendingEscapeTailAnsi ?? ''))
        const current = this.getPtyOutputSequence(ptyId)
        const gap = ring.readAfter({ seq, epoch, size: { cols, rows } }, current)
        if (
          !gap ||
          gap.some((chunk) => chunk.transformed) ||
          (gap.length > 0 && !emulator.writeSync(gap.map((chunk) => chunk.data).join(''))) ||
          !emulator.canSuspendSynchronously ||
          emulator.isAlternateScreen
        ) {
          return null
        }
        return await this.adoptProviderVisibleSnapshot(ptyId, generation, {
          ...snapshot,
          seq: current,
          visibleProjection: projectTerminalVisibleLines(emulator)
        })
      } finally {
        emulator.dispose()
      }
    } finally {
      release()
    }
  }

  protected isAntigravityMailGuardTarget(ptyId: string): boolean {
    const pty = this.ptysById.get(ptyId)
    return (
      !!pty &&
      isAntigravityMailGuardTarget({
        paneAgent: this.getPaneAgentForTuiIdle(ptyId),
        foregroundAgent: pty.foregroundAgent,
        title: pty.lastOscTitle ?? this.getTrackedDisplayTitleForPty(ptyId)
      })
    )
  }

  protected isAntigravityAwaitingUserInput(ptyId: string): boolean {
    return (
      this.isAntigravityMailGuardTarget(ptyId) &&
      (this.hasAntigravitySignalHold(ptyId) ||
        isAntigravityConfirmedPermissionScreen(this.readCurrentTrustedScreen(ptyId)))
    )
  }

  private hasAntigravitySignalHold(ptyId: string): boolean {
    return hasAntigravityInteractiveSignalHold({
      pty: this.ptysById.get(ptyId),
      getHookJoin: () => this.readHookRowJoinForPty(ptyId),
      respawnedAt: this.agentPromptExplicitStatusFloorByPtyId.get(ptyId)
    })
  }

  protected readAntigravityDeliveryScreenHold(ptyId: string): AntigravityDeliveryScreenHold {
    if (!this.isAntigravityMailGuardTarget(ptyId)) {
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

  protected providerScreenHasComposerDraft(ptyId: string): boolean | null {
    if (!this.providerSnapshotPreferredPtys.has(ptyId)) {
      return false
    }
    if (this.getPaneTerminalAgent(ptyId) === 'omp') {
      const screen = this.readCurrentProviderVisibleState(ptyId)
      const draft = screen && !screen.isAlternateScreen ? readOmpComposerDraft(screen) : null
      return draft === null ? null : Boolean(draft)
    }
    const isAntigravity = this.isAntigravityMailGuardTarget(ptyId)
    return providerVisibleScreenHasComposerDraft(
      this.readCurrentProviderVisibleState(ptyId),
      isAntigravity,
      isAntigravity || this.terminalRunFacts.readLastDrivingInputAt(ptyId) !== null
    )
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
      !showsAgentDialog(lines) &&
      detectTerminalWaitBlockedReason(lines.join('\n')) === null
    ) {
      this.restoredAgentDialogRuledOutPtys.add(ptyId)
    }
  }
}
