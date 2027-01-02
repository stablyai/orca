import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { DaemonLaunchNote } from '../../../daemon/protocol/daemon-launch-note-protocol'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground-verdict'
import type { ExactAgentName } from '../wait/launched-agent-foreground'
import type { RuntimePtyController } from './runtime-pty-controller-contract'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '#shared/workspace-layout/stable-pane-id'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { isValidTerminalTabId } from '#shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import {
  holdLaunch,
  isLaunchStarting,
  recordReattachedLaunch,
  retireLaunch
} from '../launch/launch-evidence'

type DaemonLaunchNotesHost = {
  getPtyController(): Pick<RuntimePtyController, 'setLaunchNote'> | null
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[]
  watchLaunchComposer(ptyId: string, agent: TuiAgent | null): void
  readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent,
    exact?: ExactAgentName
  ): Promise<LaunchedAgentForeground>
  /** Takes a finished launch's name and authority; `confirmedExit` false when its exit is already recorded. */
  retireLaunch(ptyId: string, confirmedExit: boolean): void
  /** Ends an agent whose launch main no longer holds, on the pane it was seen in. */
  retireLaunchlessAgent(paneKey: string): void
}

/** Main's admitted launch, kept in the daemon so a reattach after a main restart can re-arm it. */
export class DaemonLaunchNotes {
  // A restart attaches every surviving terminal, and each read can start `ps`.
  private readonly mainAttachReads = new PrioritySemaphore(4)

  constructor(private readonly host: DaemonLaunchNotesHost) {}

  /** Watch a launched agent's composer and keep its launch in the daemon. */
  watch(pty: RuntimePtyWorktreeRecord, agent: TuiAgent | null): void {
    this.host.watchLaunchComposer(pty.ptyId, agent)
    this.arm(pty)
  }

  /** Keep main's held launch in the daemon, which outlives main. */
  arm(pty: RuntimePtyWorktreeRecord): void {
    const evidence = pty.launchEvidence
    if (evidence?.kind === 'held') {
      this.host.getPtyController()?.setLaunchNote?.(pty.ptyId, {
        arm: { launchToken: evidence.token, launchConfig: evidence.config }
      })
    }
  }

  /** A command finished with no launch held; an earlier mark (a nested shell's) or an agent typed
   *  at the prompt may have left an agent's exit unproven. Runs per mark, so indexed reads only. */
  noticeLaunchlessMark(ptyId: string, confirmedExit: boolean | undefined): void {
    const pty = this.host.getPty(ptyId)
    if (!pty || !confirmedExit) {
      return
    }
    const recorded = pty.paneKey
    const paneKeys = new Set(recorded && parsePaneKey(recorded) ? [recorded] : [])
    for (const leaf of this.host.getLeavesForPty(ptyId)) {
      if (isValidTerminalTabId(leaf.tabId) && isTerminalLeafId(leaf.leafId)) {
        paneKeys.add(makePaneKey(leaf.tabId, leaf.leafId))
      }
    }
    for (const paneKey of paneKeys) {
      this.host.retireLaunchlessAgent(paneKey)
    }
  }

  /** A finished command or confirmed exit; the daemon outlives main, so a reattach must not re-arm it. */
  retireHeld(ptyId: string): RuntimePtyWorktreeRecord | undefined {
    const pty = this.host.getPty(ptyId)
    const evidence = pty?.launchEvidence
    if (evidence && evidence.kind !== 'gone' && evidence.token) {
      this.host.getPtyController()?.setLaunchNote?.(ptyId, { retire: evidence.token })
    }
    if (pty) {
      retireLaunch(pty)
    }
    return pty
  }

  /** Main attaches by itself after a restart, and on a server no pane ever does. A launch it
   *  can't judge keeps its saved options, and never replaces what a pane's reattach recorded. */
  recordMainAttach(
    ptyId: string,
    attach: Pick<PtySpawnResult, 'incarnationId' | 'launchNote' | 'launchAgent'>
  ): void {
    const { incarnationId, launchNote: note, launchAgent: agent } = attach
    const pty = this.host.getPty(ptyId)
    if (!pty || !note || !incarnationId || pty.incarnationId !== incarnationId) {
      return
    }
    if (pty.launchEvidence || (note.handoverPgid !== undefined && !agent)) {
      return
    }
    this.recordReattached(pty, incarnationId, note, agent, 'main')
  }

  /** The agent's exit was reported while its terminal stays open: the shell in front proves its launch over. */
  async retireExited(ptyId: string): Promise<void> {
    const pty = this.host.getPty(ptyId)
    const agent = pty?.launchAgent ?? pty?.launchCommandAgent
    // An earlier process's exit can be proven while this pane's next launch waits for its shell.
    if (!pty || !agent || isLaunchStarting(pty, agent)) {
      return
    }
    if ((await this.readFenced(pty, agent)) === 'shell') {
      this.host.retireLaunch(ptyId, false)
    }
  }

  /** Newer evidence (a later attach, a finished command, a fresh launch) outranks this read. */
  private async readFenced(
    pty: RuntimePtyWorktreeRecord,
    agent: TuiAgent,
    exact?: ExactAgentName,
    slots?: PrioritySemaphore
  ): Promise<LaunchedAgentForeground | 'outranked'> {
    const { launchEvidence, incarnationId } = pty
    const outranked = () =>
      pty.launchEvidence !== launchEvidence ||
      this.host.getPty(pty.ptyId) !== pty ||
      pty.incarnationId !== incarnationId
    const release = slots && (await slots.acquire(0))
    try {
      if (outranked()) {
        return 'outranked'
      }
      const foreground = await this.host
        .readLaunchedAgentForeground(pty.ptyId, agent, exact)
        .catch(() => 'unknown' as const)
      return outranked() ? 'outranked' : foreground
    } finally {
      release?.()
    }
  }

  /** An unretired note is held only while its agent still holds the foreground. Main can't tell when
   *  the host keeps no notes (an older daemon) or the foreground is unreadable (Windows). The host
   *  names the agent it started for life, so a shell in front takes that name too. */
  recordReattached(
    pty: RuntimePtyWorktreeRecord,
    incarnationId: PtyIncarnationId | undefined,
    note: DaemonLaunchNote | null | undefined,
    agent: TuiAgent | undefined,
    source: 'main' | 'pane' = 'pane'
  ): void {
    if (recordReattachedLaunch(pty, incarnationId, note, source) && agent) {
      void this.checkReattached(pty, note, agent, source)
    }
  }

  private async checkReattached(
    pty: RuntimePtyWorktreeRecord,
    note: DaemonLaunchNote | null | undefined,
    agent: TuiAgent,
    source: 'main' | 'pane'
  ): Promise<void> {
    const job: ExactAgentName = { named: false }
    const slots = source === 'main' ? this.mainAttachReads : undefined
    const foreground = await this.readFenced(pty, agent, job, slots)
    if (foreground === 'shell') {
      this.host.retireLaunch(pty.ptyId, true)
      return
    }
    if (!note || foreground === 'outranked') {
      return
    }
    // A replacement in the same terminal can have the same agent name.
    const pgid = note.handoverPgid ?? note.launchPgid
    const handedOver = note.handoverPgid !== undefined
    const knownGroup = pgid !== undefined && job.foregroundPgid !== undefined
    const sameGroup = knownGroup && job.foregroundPgid === pgid
    // An unproven group may be a setup step's, so the agent running in another one is no replacement.
    const replaced = knownGroup && !sameGroup && note.launchPgidProven === true
    const agentInFront = foreground === 'agent' && (pty.launchAgent ?? agent) === agent
    const sameJob = agentInFront && job.launched && sameGroup
    // Without a proven group a pane trusts the agent in front; main alone must not.
    const paneTrusts =
      source === 'pane' && !handedOver && !replaced && agentInFront && pty.launchAgent === agent
    if (sameJob || paneTrusts) {
      holdLaunch(pty, pty.incarnationId, {
        agent,
        token: note.launchToken,
        config: note.launchConfig
      })
    } else if (replaced || (source === 'pane' && handedOver)) {
      this.retireHeld(pty.ptyId)
    }
  }
}
