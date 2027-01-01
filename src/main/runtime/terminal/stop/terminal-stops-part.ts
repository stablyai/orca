import { isProvenProcessExit } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { WorktreeRemovalPtyStop } from '../../workspaces/removal/worktree-removal-pty-stop'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type { CoordinatorPaneRetirement } from '../lifecycle/coordinator-pane-retirement'
import { stopReplacedTerminals } from '../recovery/layout-command-pane-starts'
import { listOfPty } from '../records/runtime-terminal-state-records'
import { paneStartKey } from '../recovery/restored-pane-start'
import { AgentTerminalSleep } from './agent-terminal-sleep'
import type { ExactTerminalStop } from './exact-terminal-stop'
import type { SharedWorktreeSleeps } from './shared-worktree-sleeps'
import { createTerminalStopControls, type TerminalStopControls } from './terminal-stop-controls'
import type { TerminalStops, TerminalStopsDeps } from './terminal-stops-contract'
import type { WorktreeTerminalClose } from './worktree-terminal-close'
import type { WorktreeTerminalInventory } from './worktree-terminal-inventory'
import type { WorktreeTerminalStops } from './worktree-terminal-stop'

export class TerminalStopsPart implements TerminalStops {
  readonly removalPtys: WorktreeRemovalPtyStop
  readonly coordinatorPanes: CoordinatorPaneRetirement
  readonly terminalInventory: WorktreeTerminalInventory

  private readonly controls: TerminalStopControls
  private readonly agentTerminalSleep: AgentTerminalSleep

  constructor(private readonly deps: TerminalStopsDeps) {
    const markPaneSleeping = (ptyId: string): void => this.markPaneSleeping(ptyId)
    this.controls = createTerminalStopControls(deps, markPaneSleeping)
    this.removalPtys = this.controls.removalPtys
    this.coordinatorPanes = this.controls.coordinatorPanes
    this.terminalInventory = this.controls.terminalInventory
    this.agentTerminalSleep = new AgentTerminalSleep(
      deps,
      this.controls.exactTerminalStop,
      markPaneSleeping
    )
  }

  stopLayoutCommandTerminals(command: WindowLayoutCommand, ptyIds: readonly string[]): boolean {
    const { ptyHost, restoredPanes, restarts } = this.deps
    if (command.type === 'restartPane' || command.type === 'startPane') {
      const pane = parsePaneKey(command.paneKey)
      const key = pane && paneStartKey({ worktreeId: command.workspace, ...pane })
      if (
        restoredPanes.paneStarter().replacement(command.workspace, command.paneKey) ||
        (key && restarts.paneRestartAdmission.restarting.get(key))
      ) {
        return false
      }
    }
    return stopReplacedTerminals(ptyIds, (ptyId) => {
      restoredPanes.forgetRestoredPaneStart(ptyId)
      if (this.isProvenStopped(ptyId)) {
        return true
      }
      const settleStop = restarts.markReplacedPaneStop(command, ptyId)
      const killed = ptyHost.ptyController?.kill(ptyId) ?? false
      settleStop(killed)
      return killed
    })
  }

  stopTerminalsForWorktree(
    ...args: Parameters<WorktreeTerminalStops['stop']>
  ): ReturnType<WorktreeTerminalStops['stop']> {
    return this.controls.worktreeTerminalStops.stop(...args)
  }

  stopExactTerminalsForWorktree(
    ...args: Parameters<ExactTerminalStop['stop']>
  ): ReturnType<ExactTerminalStop['stop']> {
    return this.controls.exactTerminalStop.stop(...args)
  }

  closeTerminalsForWorktree(
    ...args: Parameters<WorktreeTerminalClose['close']>
  ): ReturnType<WorktreeTerminalClose['close']> {
    return this.controls.worktreeTerminalClose.close(...args)
  }

  sleepTerminalsForWorktree(
    ...args: Parameters<SharedWorktreeSleeps['sleep']>
  ): ReturnType<SharedWorktreeSleeps['sleep']> {
    return this.controls.sharedWorktreeSleeps.sleep(...args)
  }

  async sleepEveryListForWorktree(worktreeId: string): Promise<void> {
    const { ptysById } = this.deps.records
    const live = this.getLivePtyIdsForWorktree(worktreeId, 'every', undefined, {
      resolvedConnectionId: null
    })
    for (const list of new Set([...live].map((id) => listOfPty(ptysById.get(id) ?? {})))) {
      await this.sleepTerminalsForWorktree(`id:${worktreeId}`, { list })
    }
  }

  sleepTerminalBesideOthers(...args: Parameters<AgentTerminalSleep['sleep']>): Promise<boolean> {
    return this.agentTerminalSleep.sleep(...args)
  }

  getLivePtyIdsForWorktree(
    ...args: Parameters<WorktreeTerminalInventory['livePtyIds']>
  ): Set<string> {
    return this.terminalInventory.livePtyIds(...args)
  }

  /** Require proven exit before skipping kill; daemon hasPty only covers attached sessions, not surviving unattached ones. */
  private isProvenStopped(ptyId: string): boolean {
    const verdict = this.deps.ptyHost.getPtyLivenessVerdict(ptyId)
    const pty = this.deps.records.ptysById.get(ptyId)
    return (
      verdict?.status === 'exited' ||
      (pty !== undefined &&
        !pty.connected &&
        pty.lastExitCode !== null &&
        isProvenProcessExit(pty.lastExitCode))
    )
  }

  private markPaneSleeping(ptyId: string): void {
    const { records } = this.deps
    const { paneKey } = records.paneOfPty(records.ptysById.get(ptyId))
    if (paneKey) {
      // A slept pane still names its stopped terminal: views must wake it, never wait for it to bind.
      records.paneStarts.noteSleeping(paneKey)
    }
  }
}
