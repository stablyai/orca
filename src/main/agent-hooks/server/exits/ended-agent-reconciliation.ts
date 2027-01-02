import { paneHasStateClaims } from '#shared/agent-hook-listener/pane-state-claims'
import {
  type AgentProcessPresence,
  isSameAgentProcess
} from '#shared/agent-status/process/agent-process-presence'
import type { TmuxPaneStatus } from '../ingest/tmux-pane-status'
import { outlivesPaneCommand, type PaneAgentIdentity } from '../panes/pane-agent-identity'
import type { PaneAgents } from '../panes/pane-agents'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { PaneStatusTeardown } from '../panes/pane-status-teardown'
import type { TerminalPaneHost } from '../panes/terminal-pane-host'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { HeldClaudeStops } from '../program-status/held-claude-stops'
import type { HookStatusRows } from '../rows/hook-status-rows'
import { retainedProviderSessionRow } from '../rows/retained-provider-session-row'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { AgentEndings } from './agent-endings'
import { endedPresenceOf } from './agent-exit-evidence'
import type { AgentExits } from './agent-exits'

export type EndedProcessReconciliation = {
  endedPresence?: AgentProcessPresence
  /** `endedPresence` was read from this host's own row, which may be gone already. */
  endedLocally?: true
  /** The pane's shell is back: a process-less owner ended. 'proven' when the host's process
   *  table found the shell alone, not only a command mark standing. */
  confirmedExit?: boolean | 'proven'
  /** Keep resume identity when the pane survives the agent. */
  preserveResumeIdentity?: boolean
  /** One pane's identity, already read while its row stayed unchanged. */
  known?: { paneKey: string; identity: PaneAgentIdentity | null }
}

/** Settles panes whose agent's process ended: records the exit, clears the work it claimed, keeps its
 *  resume, and tells the terminal lifecycle of each end something proved. */
export class EndedAgentReconciliation {
  constructor(
    private readonly parts: {
      rows: HookStatusRows
      aliases: Pick<PaneKeyAliases, 'resolve'>
      agents: Pick<PaneAgents, 'identityOf' | 'preservesStoppingAgent'>
      endings: Pick<AgentEndings, 'recordExit'>
      exits: Pick<AgentExits, 'markProven'>
      teardown: Pick<PaneStatusTeardown, 'clear'>
      tmuxStatus: Pick<TmuxPaneStatus, 'selectedStatus'>
      terminals: Pick<TerminalPaneHost, 'lifecycle' | 'keepsRow'>
      heldStops: Pick<HeldClaudeStops, 'land'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
    }
  ) {}

  /** Answers how many panes held anything to clear. */
  reconcile(paneKeys: Iterable<string>, options?: EndedProcessReconciliation): number {
    return this.reconcileWith(paneKeys, options, (key) =>
      this.parts.teardown.clear(key, { emitStatusRowMutation: false })
    ).cleared
  }

  /** As `reconcile`, with the pane cleared by `clearPane`; `untouched` panes had nothing to clear. */
  reconcileWith(
    paneKeys: Iterable<string>,
    options: EndedProcessReconciliation | undefined,
    clearPane: (paneKey: string) => void
  ): { cleared: number; untouched: string[] } {
    const keys = [...paneKeys]
    // A pane being stopped or put to sleep keeps its row; its PTY's exit reports it.
    const stopping = new Set(
      keys.filter((key) =>
        this.parts.agents.preservesStoppingAgent(this.parts.aliases.resolve(key))
      )
    )
    // Read before cleanup, which deletes a row that keeps no provider session.
    const local = new Set(
      keys.filter(
        (key) =>
          options?.endedLocally ||
          this.parts.rows.get(this.parts.aliases.resolve(key))?.connectionId === null
      )
    )
    const result = this.settleEndedProcess(keys, options, clearPane)
    // Proof is a probe that found the process gone, the agent's own end hook, or the host finding
    // the shell alone. A mark standing where no host can prove it (SSH, WSL) may be a Ctrl-Z.
    const ended = options?.endedPresence
    for (const paneKey of ended || options?.confirmedExit === 'proven' ? keys : []) {
      const resolved = this.parts.aliases.resolve(paneKey)
      if (stopping.has(paneKey)) {
        continue
      }
      const now = this.parts.rows.get(resolved)?.agentPresence
      // A newer live agent owns the pane: the old one's end is not its news.
      if (
        !now?.process ||
        now.ended ||
        (ended?.process && isSameAgentProcess(now.process, ended.process))
      ) {
        // Before its terminal is restored nobody hears this; the restart report reads the proof.
        this.parts.exits.markProven(resolved)
        this.parts.terminals.lifecycle?.agentExited?.(
          resolved,
          local.has(paneKey) ? ended?.process : undefined
        )
      }
    }
    return result
  }

  /** Reconcile dead panes whose restored PTYs may never rebuild the spawn-time ptyPaneKey mapping. */
  private settleEndedProcess(
    paneKeys: Iterable<string>,
    options: EndedProcessReconciliation | undefined,
    clearPane: (paneKey: string) => void
  ): { cleared: number; untouched: string[] } {
    const untouched: string[] = []
    let cleared = 0
    for (const paneKey of paneKeys) {
      const resolvedPaneKey = this.parts.aliases.resolve(paneKey)
      this.parts.heldStops.land(resolvedPaneKey)
      const previous = this.parts.rows.get(resolvedPaneKey)
      if (
        this.parts.agents.preservesStoppingAgent(resolvedPaneKey) &&
        (!previous?.paneSleep || this.parts.terminals.keepsRow(previous))
      ) {
        untouched.push(resolvedPaneKey)
        continue
      }
      let identity =
        options?.known?.paneKey === resolvedPaneKey ? options.known.identity : undefined
      const identityOf = () =>
        identity === undefined
          ? (identity = this.parts.agents.identityOf(resolvedPaneKey))
          : identity
      const endedPresence =
        options?.endedPresence ??
        // A process the presence probe reaches gets its exit from the probe, not a possibly newer
        // row (WSL/SSH have no probe, so their mark stands); a shared server (tmux, OpenCode)
        // outlives the command that finished at the pane's shell.
        (options?.confirmedExit &&
        (!previous?.agentPresence?.process || previous.connectionId !== null) &&
        !outlivesPaneCommand(identityOf())
          ? previous
            ? endedPresenceOf(previous)
            : { agent: identityOf()?.status.agentType ?? 'unknown', ended: true }
          : undefined)
      const recorded = endedPresence
        ? this.parts.endings.recordExit(
            paneKey,
            endedPresence,
            identityOf()?.status,
            !previous?.attachedFrom
          )
        : undefined
      if (!this.hasLiveClaimsForPaneKey(resolvedPaneKey)) {
        untouched.push(resolvedPaneKey)
        continue
      }
      const resumeRow = options?.preserveResumeIdentity
        ? retainedProviderSessionRow(previous)
        : null
      const retained = resumeRow && recorded ? { ...resumeRow, agentPresence: recorded } : resumeRow
      clearPane(resolvedPaneKey)
      if (retained) {
        this.parts.rows.write(retained, 'main-status-cleanup')
        this.parts.persistence.schedule()
      }
      this.parts.commits.commit(previous, retained)
      cleared += 1
    }
    return { cleared, untouched }
  }

  /** Include latches that can revive work even when the visible row is done. */
  private hasLiveClaimsForPaneKey(paneKey: string): boolean {
    return (
      Boolean(this.parts.tmuxStatus.selectedStatus(paneKey)) ||
      paneHasStateClaims(this.parts.rows.state, paneKey)
    )
  }
}
