import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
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
} from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import {
  holdLaunch,
  recordReattachedLaunch,
  retireLaunch,
  type LaunchEvidence
} from '../launch/launch-evidence'

export type DaemonLaunchNotesHost = {
  getPtyController(): Pick<RuntimePtyController, 'setLaunchNote'> | null
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[]
  watchLaunchComposer(ptyId: string, agent: TuiAgent | null): void
  readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent,
    exact?: ExactAgentName
  ): Promise<LaunchedAgentForeground>
  /** Ends an agent whose launch main no longer holds, on the pane it was seen in. */
  retireLaunchlessAgent(paneKey: string): void
}

/** Main's admitted launch, kept in the daemon so a reattach after a main restart can re-arm it. */
export class DaemonLaunchNotes {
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

  /** Main attaches by itself after a restart, and on a server no pane ever does. After an update, a
   *  launch it can't prove is left for a pane's reattach to judge. */
  recordMainAttach(
    ptyId: string,
    attach: Pick<PtySpawnResult, 'incarnationId' | 'launchNote' | 'launchAgent'>
  ): void {
    const { incarnationId, launchNote: note, launchAgent: agent } = attach
    const pty = this.host.getPty(ptyId)
    if (!pty || !note || !incarnationId || pty.incarnationId !== incarnationId) {
      return
    }
    if (note.handoverPgid !== undefined && (!agent || pty.launchEvidence)) {
      return
    }
    this.recordReattached(pty, incarnationId, note, agent, 'main')
  }

  /** An unretired note is held only while its agent still holds the foreground. Main can't tell when
   *  the host keeps no notes (an older daemon) or the foreground is unreadable (Windows). */
  recordReattached(
    pty: RuntimePtyWorktreeRecord,
    incarnationId: PtyIncarnationId | undefined,
    note: DaemonLaunchNote | null | undefined,
    agent: TuiAgent | undefined,
    source: 'main' | 'pane' = 'pane'
  ): void {
    const pending = recordReattachedLaunch(pty, incarnationId, note)
    if (pending && note && incarnationId && agent) {
      void this.checkReattached(pty, pending, incarnationId, note, agent, source)
    }
  }

  private async checkReattached(
    pty: RuntimePtyWorktreeRecord,
    pending: LaunchEvidence,
    incarnationId: PtyIncarnationId,
    note: DaemonLaunchNote,
    agent: TuiAgent,
    source: 'main' | 'pane'
  ): Promise<void> {
    const job: ExactAgentName = { named: false }
    const foreground = await this.host
      .readLaunchedAgentForeground(pty.ptyId, agent, job)
      .catch(() => 'unknown' as const)
    // Newer evidence (a later attach, a finished command, a fresh launch) outranks this read.
    if (
      pty.launchEvidence !== pending ||
      this.host.getPty(pty.ptyId) !== pty ||
      pty.incarnationId !== incarnationId
    ) {
      return
    }
    // A replacement in the same terminal can have the same agent name.
    const pgid = note.handoverPgid ?? note.launchPgid
    const knownGroup = pgid !== undefined && job.foregroundPgid !== undefined
    const agentInFront = foreground === 'agent' && (pty.launchAgent ?? agent) === agent
    if (agentInFront && job.launched && knownGroup && job.foregroundPgid === pgid) {
      holdLaunch(pty, incarnationId, { agent, token: note.launchToken, config: note.launchConfig })
    } else if (
      foreground === 'shell' ||
      (knownGroup && job.foregroundPgid !== pgid) ||
      (source === 'pane' && note.handoverPgid !== undefined)
    ) {
      this.retireHeld(pty.ptyId)
    }
  }
}
