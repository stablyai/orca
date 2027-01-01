import { agentExitEnding } from '../../../terminal/lifecycle/agent-exit-ending'
import type { AgentWorkersDeps } from '../agent-workers-contract'
import type { WorkerExitSettlement } from './worker-exit-settlement'

/** Agents that ended while their terminals stayed open, so no PTY exit will tell their Dispatches. */
export class WorkerAgentExits {
  /** Panes whose proven exit waits for an in-place replacement stop, replayed if that stop fails. */
  private readonly deferredPaneByPtyId = new Map<string, string>()

  constructor(
    private readonly deps: AgentWorkersDeps,
    private readonly settlement: WorkerExitSettlement
  ) {}

  /** The hook server proved this pane's agent ended: its process gone, its shell alone, or its own end hook. */
  observe(paneKey: string): void {
    const { records, ptyHost, ingestion } = this.deps
    const handle = records.getTerminalHandleForPaneKey(paneKey)
    const ptyId = handle ? records.resolveLeafForHandle(handle)?.ptyId : undefined
    if (!ptyId) {
      return
    }
    const pty = records.ptysById.get(ptyId)
    const stops = records.intentionalPtyStops.claimExit(ptyId, pty?.incarnationId)
    if (stops.includes('replaced-resume')) {
      if (records.intentionalPtyStops.isKindInFlight(ptyId, 'replaced-resume')) {
        this.deferredPaneByPtyId.set(ptyId, paneKey)
      }
      return
    }
    this.retireRestoredStatus(ptyId)
    void ingestion().clearAgentTitleAtShell(ptyId)
    // A stop asked for ends the terminal too, and its PTY exit retires the launch.
    if (stops.length === 0 && !ptyHost.isPtyStopRequested(ptyId)) {
      void ptyHost.daemonLaunchNotes.retireExited(ptyId)
    }
    // Closing a terminal ends its agent before the PTY exits, and that is still the close.
    const closed =
      ptyHost.isPtyStopRequested(ptyId) && !records.ptyExitFacts.stoppedUnasked(stops, pty)
    this.settlement.agentEnded(ptyId, { ...agentExitEnding(closed), startDecides: true })
  }

  stopSettled(ptyId: string, stopped: boolean): void {
    const paneKey = this.deferredPaneByPtyId.get(ptyId)
    if (!paneKey) {
      return
    }
    this.deferredPaneByPtyId.delete(ptyId)
    if (!stopped) {
      this.observe(paneKey)
    }
  }

  forgetDeferred(ptyId: string): void {
    this.deferredPaneByPtyId.delete(ptyId)
  }

  /** A foreground read taken while the agent was still quitting restored the status its cleared
   *  title had dropped; with the end proven, a title that reads as no agent drops it again. */
  private retireRestoredStatus(ptyId: string): void {
    const { records, output, tabs, ingestion } = this.deps
    const pty = records.ptysById.get(ptyId)
    const entry = output.titleTrackers.get(ptyId)
    const title = entry?.lastTitle
    if (!pty || !entry || !title || pty.lastAgentStatus === null) {
      return
    }
    const raw = pty.titleDisplayClear?.title ?? title.raw
    if (output.classifyPtyTitleStatus(ptyId, raw) !== null) {
      return
    }
    entry.tracker.forgetAgentStatus()
    if (
      ingestion().applyTrackedPtyTitle(ptyId, raw, title.normalized, undefined, {
        statusOnly: true
      })
    ) {
      tabs.agentStatusHeartbeat.observeSemanticTitle(ptyId)
      tabs.touchMobileSessionSnapshotsForPty(ptyId)
    }
  }
}
