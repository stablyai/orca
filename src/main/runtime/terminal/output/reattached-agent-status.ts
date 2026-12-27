import type {
  RuntimePtyWorktreeRecord,
  RuntimeHeadlessTerminal
} from '../records/runtime-terminal-state-records'
import type { AgentStatus } from '#shared/agent-status/title/agent-title-core'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { hookLeadTurnState } from '#shared/agent-status/lifecycle/hook-lead-turn-state'
import { restoreFromReattachedReadyScreen } from '../wait/reattached-ready-screen'
import { mailReadsComposerAtRest } from '../wait/statusless-agent-mail-readiness'
import {
  admitRestoredTerminalReport,
  hasCommandBoundarySinceReattach,
  hasTerminalCommandPainted,
  spendReattachedRepaintRequest
} from '../input/terminal-command-paint-record'
import type { TerminalScreens } from './terminal-screens'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'

export type ReattachedAgentStatusHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getModel(ptyId: string): RuntimeHeadlessTerminal | undefined
  getLifecycleGeneration(ptyId: string): number
  collectPaneKeys(ptyId: string): Iterable<string>
  identifyForeground(ptyId: string): Promise<TerminalAgent | null>
  isRetainedFrameProven(ptyId: string, agent: string): Promise<boolean>
  requestRepaint(ptyId: string): Promise<boolean> | undefined
  applyStatus(ptyId: string, title: string, status: AgentStatus, observedLive: boolean): void
}

/** Restores the status of an agent that kept running while main was away. */
export class ReattachedAgentStatus {
  constructor(
    private readonly host: ReattachedAgentStatusHost,
    private readonly screens: TerminalScreens
  ) {}

  /** A surviving process main never saw live still has its agent's last own report, which the hook
   *  server restores across restarts while its writer can still be the pane's agent. Without a report,
   *  a screen-ruled agent's strong ready screen counts once that agent repaints it: such agents may
   *  write no title at rest, and a retained frame may be an earlier program's. */
  restore(ptyId: string): void {
    const pty = this.host.getPty(ptyId)
    if (!pty?.connected || pty.lastAgentStatusObservedLive) {
      return
    }
    const { incarnationId } = pty
    const generation = this.host.getLifecycleGeneration(ptyId)
    // A respawn, an exit or a live report since the reattach decides instead.
    const isCurrent = (): boolean =>
      this.host.getPty(ptyId) === pty &&
      pty.incarnationId === incarnationId &&
      this.host.getLifecycleGeneration(ptyId) === generation &&
      pty.connected &&
      !pty.lastAgentStatusObservedLive &&
      !hasCommandBoundarySinceReattach(pty)
    const paneKeys = [...this.host.collectPaneKeys(ptyId)]
    void Promise.all([
      this.host.identifyForeground(ptyId),
      // Why: the ready-screen read needs the seeded snapshot applied.
      this.host.getModel(ptyId)?.writeChain,
      ...paneKeys.map((paneKey) => agentHookServer.readRestoredAgentStatus(paneKey))
    ]).then(async ([agent, , ...reports]) => {
      const report = reports.find((candidate) => candidate !== null)
      const turn = agent && report ? hookLeadTurnState(report) : null
      // A host that cannot repaint (Windows ConPTY, older daemons) still restores a proven frame.
      const proven = !turn && !!agent && (await this.host.isRetainedFrameProven(ptyId, agent))
      if (!isCurrent()) {
        return
      }
      // A done report outlives a menu or draft opened since, so mail still asks the composer.
      const composerDecides = turn === 'done' && mailReadsComposerAtRest(agent)
      // Without a readable screen the composer still owes a paint, so the repaint request must stay.
      if (proven || (composerDecides && this.screens.readCaughtUpRuled(ptyId))) {
        pty.commandPaint?.vouchRetainedPaint()
      }
      if (turn) {
        this.apply(ptyId, turn === 'done' ? 'idle' : turn, !composerDecides)
      } else if (agent) {
        restoreFromReattachedReadyScreen({
          agent,
          readScreen: () => this.screens.readCaughtUpRuled(ptyId),
          readOutputClockAt: () => this.readOutputClockAt(ptyId),
          hasPaintedSinceReattach: () => hasTerminalCommandPainted(pty),
          requestRepaint: () => this.requestRepaint(ptyId),
          isCurrent,
          applyIdle: () => this.apply(ptyId, 'idle')
        })
      }
    })
  }

  /** One repaint per reattach, whether restored status or a queued wait asks first. */
  requestRepaint(ptyId: string): void {
    spendReattachedRepaintRequest(this.host.getPty(ptyId), () => this.host.requestRepaint(ptyId))
  }

  /** The restored report speaks for the process now running, so it counts as current. */
  apply(ptyId: string, status: AgentStatus, observedLive = true): void {
    const pty = this.host.getPty(ptyId)
    const title = pty?.lastOscTitle ?? ''
    this.host.applyStatus(ptyId, title, status, observedLive)
    admitRestoredTerminalReport(pty, Date.now())
  }

  readOutputClockAt(ptyId: string | null | undefined): number | null {
    const pty = ptyId ? this.host.getPty(ptyId) : undefined
    return pty ? (pty.lastOutputAt ?? pty.outputObservedSince ?? null) : null
  }
}
