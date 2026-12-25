import { OrcaRuntimeWithOnPtyExit } from '../lifecycle/pty-exit-lifecycle'
import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import type { RuntimeTerminalDriverState } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { shouldHostPaneAnswerPtyQueries } from '../output/terminal-model-query-authority'
import {
  isDrivingInputKind,
  type TerminalInputKind
} from '../../../../shared/terminal/input/terminal-input-kind'
import { isUntypedTerminalInput } from '../../../../shared/terminal/input/terminal-untyped-input'
import { getPtyTerminalState, getTerminalState } from '../wait/terminal-wait-results'

// Orphaned verdicts are bounded; active PTYs retain theirs until new evidence resolves them.
const MAX_TRACKED_PTY_LIVENESS_VERDICTS = 256

export abstract class OrcaRuntimeWithMarkPtyLivenessUnverifiable extends OrcaRuntimeWithOnPtyExit {
  protected abstract leafExistsForPty(ptyId: string): boolean

  /** Lost host contact never proves exit; detached relay PTYs outlive their provider. */
  markPtyLivenessUnverifiable(ptyId: string, reason: string): void {
    this.rememberPtyLivenessVerdict(ptyId, { status: 'unverifiable', reason })
  }

  /** Fence positive host observations by sequence so slow inventory cannot overwrite newer lost-contact evidence. */
  markPtyLivenessLive(ptyId: string, observedNoLaterThan?: number): void {
    const tracked = this.ptyLivenessVerdictByPtyId.get(ptyId)
    if (observedNoLaterThan !== undefined && tracked && tracked.observedAt > observedNoLaterThan) {
      return
    }
    if (tracked?.verdict.status === 'unverifiable') {
      void this.recheckHookAgentPresenceForPty(ptyId)
    }
    this.rememberPtyLivenessVerdict(ptyId, { status: 'live', ptyIds: [ptyId] })
  }

  markPtyStopRequested(ptyId: string, source?: 'operator'): void {
    this.intentionalPtyStops.noteStopRequest(ptyId, source)
    this.stopRequestedPtyIds.add(ptyId) // Exit codes alone cannot identify operator closes (STA-4603).
  }

  /** A stop that failed or was refused: the PTY runs on, so nothing may read it as closing. */
  clearPtyStopRequest(ptyId: string): void {
    this.stopRequestedPtyIds.delete(ptyId)
  }

  isPtyStopRequested(ptyId: string): boolean {
    return this.stopRequestedPtyIds.has(ptyId)
  }

  /** Null means no defensible claim, never proof of death. Kill authorization fails closed; recovery instead refuses positive live/unverifiable verdicts. */
  getPtyLivenessVerdict(ptyId: string): PtyLivenessVerdict | null {
    return this.ptyLivenessVerdictByPtyId.get(ptyId)?.verdict ?? null
  }

  protected isPtyKnownExited(ptyId: string): boolean {
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      // Disconnected can mean dropped relay contact; only exited state ends watching.
      return getPtyTerminalState(pty) === 'exited'
    }
    // Graph leaves can outlive or precede PTY records; consult both so dead-terminal waits cannot hang.
    return this.getLeavesForPty(ptyId).some((leaf) => getTerminalState(leaf) === 'exited')
  }

  subscribeToPtyExit(ptyId: string, listener: () => void): () => void {
    return this.ptyExitListeners.subscribe(ptyId, listener)
  }

  waitForPtyExitRecord(ptyId: string, timeoutMs: number): Promise<boolean> {
    return this.ptyExitListeners.waitForRecord(ptyId, timeoutMs)
  }

  protected rememberPtyLivenessVerdict(ptyId: string, verdict: PtyLivenessVerdict): void {
    // Retain certified exits against weak observations; only host-delivered exit evidence may establish exited (docs/agents-md-refs/ssh-execution-boundary.md).
    this.ptyLivenessVerdictByPtyId.delete(ptyId)
    this.ptyLivenessObservationSequence += 1
    this.ptyLivenessVerdictByPtyId.set(ptyId, {
      verdict,
      observedAt: this.ptyLivenessObservationSequence
    })
    this.terminalIdentity.handleTouches.touchPty(ptyId)
    while (this.ptyLivenessVerdictByPtyId.size > MAX_TRACKED_PTY_LIVENESS_VERDICTS) {
      let oldestOrphaned: string | null = null
      for (const candidate of this.ptyLivenessVerdictByPtyId.keys()) {
        if (
          !this.ptysById.has(candidate) &&
          !this.handleByPtyId.has(candidate) &&
          !this.leafExistsForPty(candidate)
        ) {
          oldestOrphaned = candidate
          break
        }
      }
      if (!oldestOrphaned) {
        return
      }
      if (this.ptyLivenessVerdictByPtyId.delete(oldestOrphaned)) {
        this.terminalIdentity.handleTouches.touchPty(oldestOrphaned)
      }
    }
  }

  protected forgetPtyLivenessVerdict(ptyId: string, observedNoLaterThan?: number): void {
    const tracked = this.ptyLivenessVerdictByPtyId.get(ptyId)
    // An inventory's weak absence cannot revoke an earlier host-certified exit.
    if (tracked?.verdict.status === 'exited') {
      return
    }
    if (observedNoLaterThan !== undefined && tracked && tracked.observedAt > observedNoLaterThan) {
      return
    }
    if (this.ptyLivenessVerdictByPtyId.delete(ptyId)) {
      this.terminalIdentity.handleTouches.touchPty(ptyId)
    }
  }

  getDriver(ptyId: string): RuntimeTerminalDriverState {
    return this.terminalDrivers.get(ptyId)
  }

  /** The host's own pane shows this PTY and answers its queries; a desktop view's replies are dropped. */
  isHostPaneTerminalQueryOwner(ptyId: string): boolean {
    return shouldHostPaneAnswerPtyQueries(ptyId, this.getDriver(ptyId).kind === 'mobile')
  }

  isRemoteDesktopResizeDriven(ptyId: string): boolean {
    return this.remoteDesktopFloor.isResizeDriven(ptyId)
  }

  getRemoteDesktopFitHold(
    ptyId: string,
    subscriptionKey: string
  ): { mode: 'remote-desktop-fit' | 'desktop-fit'; cols: number; rows: number } {
    return this.remoteDesktopFloor.getFitHold(ptyId, subscriptionKey)
  }

  recordRemoteDesktopHostReclaimTarget(ptyId: string, cols: number, rows: number): void {
    this.remoteDesktopFloor.recordHostReclaimTarget(ptyId, cols, rows)
  }

  // Why: attachment only records geometry. Passive hydration/reconnect must not
  // steal the shared PTY from the desktop where the user is actively working.
  async updateRemoteDesktopViewer(
    ptyId: string,
    subscriptionKey: string,
    clientId: string,
    cols: number,
    rows: number,
    claim = true
  ): Promise<boolean> {
    return this.remoteDesktopFloor.updateViewer(ptyId, subscriptionKey, clientId, cols, rows, claim)
  }

  claimRemoteDesktopHost(ptyId: string, cols: number, rows: number): Promise<boolean> {
    return this.remoteDesktopFloor.claimHost(ptyId, cols, rows)
  }

  noteRemoteDesktopHostInput(ptyId: string, inputKind: TerminalInputKind, data: string): void {
    if (isDrivingInputKind(inputKind) && !isUntypedTerminalInput(data)) {
      this.remoteDesktopFloor.noteHostInput(ptyId)
    }
  }

  unregisterRemoteDesktopViewer(ptyId: string, subscriptionKey: string): Promise<boolean> {
    return this.unregisterRemoteDesktopViewers(ptyId, [subscriptionKey])
  }

  unregisterRemoteDesktopViewers(
    ptyId: string,
    subscriptionKeys: Iterable<string>
  ): Promise<boolean> {
    return this.remoteDesktopFloor.unregisterViewers(ptyId, subscriptionKeys)
  }

  // One-shot viewport RPCs have no disconnect cleanup; refresh only stream-owned floors or host width would remain pinned after departure.
  refreshRemoteDesktopViewer(
    ptyId: string,
    clientId: string,
    cols: number,
    rows: number,
    claim = false
  ): Promise<boolean> {
    return this.remoteDesktopFloor.refreshViewer(ptyId, clientId, cols, rows, claim)
  }

  beginMobileInputFloor(
    ptyId: string,
    clientId: string
  ): { commit: () => Promise<void>; rollback: () => void } | null {
    return this.terminalDrivers.beginMobileInputFloor(ptyId, clientId)
  }
}
