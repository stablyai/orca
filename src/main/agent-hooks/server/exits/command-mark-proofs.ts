import { isLocalHookConnectionId } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import {
  type AgentProcessIdentity,
  type AgentProcessPresence,
  type AgentProcessVerdict,
  isSameAgentProcess
} from '#shared/agent-status/process/agent-process-presence'
import { probeAgentProcessPresence } from '#shared/agent-status/process/agent-process-presence-probe'
import type { TmuxPaneStatus } from '../ingest/tmux-pane-status'
import { outlivesPaneCommand } from '../panes/pane-agent-identity'
import type { PaneAgents } from '../panes/pane-agents'
import { paneCacheKeyMatchesTab } from '../panes/pane-cache-keys'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { PaneStatusTeardown } from '../panes/pane-status-teardown'
import type { TerminalPaneHost } from '../panes/terminal-pane-host'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type {
  EndedAgentReconciliation,
  EndedProcessReconciliation
} from './ended-agent-reconciliation'
import { UnprovenAgentExits } from './unproven-agent-exits'
import { readHostAgentProcess } from './windows-hook-agent-process'

type MarkedAgent = { presence: AgentProcessPresence; process: AgentProcessIdentity }

/** Proves the ends a command mark only suggests: Ctrl-Z and a shell nested in the agent finish
 *  commands too, so a local agent's own process answers, a stopped one counting as not gone. */
export class CommandMarkProofs {
  private readonly unprovenExits = new UnprovenAgentExits((paneKey) =>
    this.confirmShellAlone(paneKey)
  )
  /** Agents a mark did not prove gone (stopped, or under a nested shell): the pane's next mark asks again. */
  private readonly aliveAfterMark = new Map<string, MarkedAgent>()

  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'get'>
      aliases: Pick<PaneKeyAliases, 'resolve'>
      agents: Pick<PaneAgents, 'identityOf' | 'hasVerifiableProcess'>
      terminals: Pick<TerminalPaneHost, 'lifecycle'>
      teardown: Pick<PaneStatusTeardown, 'revokeAuthority' | 'clearRevoked' | 'clearProcessState'>
      reconciliation: Pick<EndedAgentReconciliation, 'reconcile' | 'reconcileWith'>
      tmuxStatus: Pick<TmuxPaneStatus, 'clearPane'>
      persistence: Pick<StatusPersistence, 'schedule'>
      checkPresence: (paneKey: string) => Promise<AgentProcessVerdict | null>
    }
  ) {}

  /** The pane's launch ended, or a prompt's mark landed with no launch held (`launchRetired`). */
  retireProcessAuthority(
    paneKey: string,
    options?: Pick<EndedProcessReconciliation, 'confirmedExit'> & { launchRetired?: true }
  ): void {
    const resolved = this.parts.aliases.resolve(paneKey)
    // The retirement revokes the row a later probe would read, so the process is read first.
    const row = this.parts.rows.get(resolved)
    const presence =
      options?.confirmedExit === true &&
      row?.connectionId === null &&
      this.parts.agents.hasVerifiableProcess(resolved)
        ? row.agentPresence
        : undefined
    if (options?.launchRetired) {
      this.noticeLaunchlessMark(resolved)
    } else {
      this.retireLaunch(paneKey, resolved, options?.confirmedExit === true)
    }
    const marked = presence?.process
      ? { presence, process: presence.process }
      : options?.launchRetired
        ? this.aliveAfterMark.get(resolved)
        : undefined
    if (marked) {
      void this.recordMarkedExitIfGone(resolved, marked)
    }
  }

  /** The pane's live local agent's process its hooks reported, else, with no live agent, the one a mark left
   *  stopped: a newer agent that named none must not take an older stopped one's. */
  readonly readPaneAgentProcess = (paneKey: string): AgentProcessIdentity | null => {
    const resolved = this.parts.aliases.resolve(paneKey)
    const row = this.parts.rows.get(resolved)
    if (row && !row.agentPresence?.ended) {
      // A relayed or WSL agent's process is not this host's to probe.
      return row.connectionId === null ? (row.agentPresence?.process ?? null) : null
    }
    return this.aliveAfterMark.get(resolved)?.process ?? null
  }

  private retireLaunch(paneKey: string, resolved: string, commandFinished: boolean): void {
    const identity = this.parts.agents.identityOf(paneKey)
    const shared = outlivesPaneCommand(identity)
    // A command mark can come from a shell nested in a live agent; one with no process to probe
    // ends only on the host's word that the pane's shell is alone.
    const verifiable = this.parts.agents.hasVerifiableProcess(paneKey)
    const unprovable = identity?.ended === false && !shared && !verifiable
    // A mark's exit status can't tell a quit from a stop (Ctrl-Z). A local process answers through
    // its presence probe, a stopped one included; one the probe can't reach (SSH, WSL) lets the
    // mark stand, as on main.
    const awaitsHost = commandFinished && !verifiable
    const probed = this.parts.rows.get(resolved)?.connectionId === null
    const confirmedExit = commandFinished && verifiable && !probed
    const { paneKeys, authorityChanged } = this.parts.teardown.revokeAuthority(paneKey)
    const { untouched } = this.parts.reconciliation.reconcileWith(
      paneKeys,
      { confirmedExit, preserveResumeIdentity: !confirmedExit && !shared },
      (key) => this.parts.teardown.clearRevoked(key)
    )
    // A stopped agent (Ctrl-Z) refuses the proof, and a later mark proves its quit.
    this.unprovenExits.launchRetired(resolved, unprovable && awaitsHost, awaitsHost)
    for (const key of untouched) {
      this.parts.tmuxStatus.clearPane(key)
      this.parts.teardown.clearProcessState(key)
    }
    if (authorityChanged) {
      this.parts.persistence.schedule()
    }
  }

  private async confirmShellAlone(resolved: string): Promise<boolean> {
    const row = this.parts.rows.get(resolved)
    const identity = this.parts.agents.identityOf(resolved)
    const agent = identity?.status.agentType
    const alone = await this.parts.terminals.lifecycle?.confirmShellAlone?.(resolved, agent)
    // A newer row may be the same conversation's; only a later proof can settle it.
    if (this.parts.rows.get(resolved) !== row) {
      return false
    }
    if (alone === false) {
      return false
    }
    this.parts.reconciliation.reconcile([resolved], {
      preserveResumeIdentity: true,
      confirmedExit: alone === true ? 'proven' : true,
      known: { paneKey: resolved, identity }
    })
    return true
  }

  /** Shells without command marks need the owning host's process-tree proof. */
  async reconcileQuietShell(paneKey: string): Promise<void> {
    const resolved = this.parts.aliases.resolve(paneKey)
    // A verifiable process answers for itself (exited, stopped or live); the quiet shell proves
    // nothing. A command mark's proof owns a tracked pane; reconciling here would forget it.
    const tracked = this.unprovenExits.has(resolved)
    if (tracked || this.parts.agents.hasVerifiableProcess(resolved)) {
      await (tracked ? this.unprovenExits.settled(resolved) : this.parts.checkPresence(resolved))
      return
    }
    const row = this.parts.rows.get(resolved)
    const identity = this.parts.agents.identityOf(resolved)
    const agent = identity?.status.agentType
    // An ended agent needs no proof.
    const confirmedExit =
      identity?.ended === false &&
      !outlivesPaneCommand(identity) &&
      agent &&
      (await this.parts.terminals.lifecycle?.confirmProcessExit?.(resolved, agent))
    if (this.parts.rows.get(resolved) !== row) {
      return
    }
    this.parts.reconciliation.reconcile([resolved], {
      preserveResumeIdentity: true,
      // Only the host's proof reports the exit; an unanswered check still clears the row.
      confirmedExit: confirmedExit === true ? 'proven' : confirmedExit === null,
      known: { paneKey: resolved, identity }
    })
  }

  private async recordMarkedExitIfGone(resolved: string, marked: MarkedAgent): Promise<void> {
    // Held while probing, so a mark landing meanwhile asks again.
    this.aliveAfterMark.set(resolved, marked)
    const verdict = await probeAgentProcessPresence(marked.process, readHostAgentProcess).catch(
      () => null
    )
    const retained = this.aliveAfterMark.get(resolved)
    // Another probe of this mark already answered, or a newer agent's mark replaced it.
    if (!retained || !isSameAgentProcess(retained.process, marked.process)) {
      return
    }
    this.aliveAfterMark.delete(resolved)
    // A newer live agent owns the pane, even one that reported no process: this end is not its news.
    const row = this.parts.rows.get(resolved)
    const now = row?.agentPresence
    if (now && !now.ended && !(now.process && isSameAgentProcess(now.process, marked.process))) {
      return
    }
    if (verdict !== 'exited') {
      // Alive, stopped (which reads as unverifiable) or unread: not proven gone.
      this.aliveAfterMark.set(resolved, marked)
    } else if (now || !row || row.providerSessionOnly) {
      // Else the row is a successor's that names no presence (OSC 7501), and stays.
      this.parts.reconciliation.reconcile([resolved], {
        preserveResumeIdentity: true,
        endedPresence: { ...marked.presence, ended: true },
        endedLocally: true
      })
    }
  }

  /** A sleep settles every pane's exit proofs together, so their fresh process-table reads
   *  coalesce into one; the capture's own presence reads then find them answered. */
  async settleForSleep(paneKey: string): Promise<null> {
    const resolved = this.parts.aliases.resolve(paneKey)
    if (!this.forgetUnowedExitProof(resolved)) {
      await this.unprovenExits.settled(resolved, true)
    }
    return null
  }

  /** A pane's agent that now reports a process its presence probe can check, became a shared
   *  host's, or already ended is owed no shell proof. Only a local row's process is probed; a WSL
   *  guest's PID is not main's to check. */
  private exitProofOwed(resolved: string): boolean {
    const identity = this.parts.agents.identityOf(resolved)
    return (
      identity?.ended === false &&
      !outlivesPaneCommand(identity) &&
      !(
        this.parts.rows.get(resolved)?.connectionId === null &&
        this.parts.agents.hasVerifiableProcess(resolved)
      )
    )
  }

  private forgetUnowedExitProof(resolved: string): boolean {
    if (!this.unprovenExits.has(resolved) || this.exitProofOwed(resolved)) {
      return false
    }
    this.unprovenExits.forget(resolved)
    return true
  }

  /** A prompt's mark with no launch held: an agent typed there, or one an earlier mark left
   *  unproven, may have ended. Only a hook row or a tracked pane can hold one, so the mark of a
   *  plain shell, which lands on every prompt, skips the saved-record read. */
  private noticeLaunchlessMark(resolved: string): void {
    const row = this.parts.rows.get(resolved)
    if (!this.unprovenExits.has(resolved) && !row) {
      return
    }
    if (!this.exitProofOwed(resolved)) {
      this.unprovenExits.forget(resolved)
      return
    }
    // Main retired a local pane's record when its shell came back; a POSIX host now proves that,
    // and Windows and WSL, which give no proof, let the mark stand. SSH retires it in the window.
    this.unprovenExits.onCommandFinished(resolved, isLocalHookConnectionId(row?.connectionId))
  }

  /** Settles once the proof now running for the pane has decided. */
  settled(paneKey: string): Promise<void> {
    return this.unprovenExits.settled(paneKey)
  }

  /** `paneRetired`: the pane's PTY is gone, not just its agent. */
  forget(paneKey: string, paneRetired: boolean): void {
    this.unprovenExits.forget(paneKey)
    if (paneRetired) {
      this.aliveAfterMark.delete(paneKey)
    }
  }

  forgetTab(tabId: string): void {
    this.unprovenExits.forgetWhere((key) => paneCacheKeyMatchesTab(key, tabId))
    for (const key of this.aliveAfterMark.keys()) {
      if (paneCacheKeyMatchesTab(key, tabId)) {
        this.aliveAfterMark.delete(key)
      }
    }
  }
}
