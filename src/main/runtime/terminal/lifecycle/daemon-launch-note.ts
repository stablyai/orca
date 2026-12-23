import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { DaemonLaunchNote } from '../../../daemon/protocol/daemon-launch-note-protocol'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { commandMarkAgent } from '../output/command-finish-arbiter'
import { readForegroundPastSightings } from './foreground-agent-sightings'
import {
  isTerminalLeafId,
  makePaneKey,
  parsePaneKey
} from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import { holdLaunch, recordReattachedLaunch, retireLaunch } from '../launch/launch-evidence'
import { OrcaRuntimeWithInvalidateAllHandlesForPty } from './pty-handle-invalidation'

/** Main's admitted launch, kept in the daemon so a reattach after a main restart can re-arm it. */
export abstract class OrcaRuntimeWithDaemonLaunchNote extends OrcaRuntimeWithInvalidateAllHandlesForPty {
  abstract readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent
  ): Promise<LaunchedAgentForeground>

  protected abstract watchLaunchComposer(ptyId: string, agent: TuiAgent | null): void

  protected abstract retirePtyAgentLaunchAuthority(
    ptyId: string,
    confirmedExit?: boolean,
    shellProven?: boolean
  ): void

  /** An agent's exit was proven while its terminal stays open; its launch retires once the shell is in front. */
  protected async retireExitedPtyAgent(
    ptyId: string,
    isPaneHeldByRestart: () => boolean
  ): Promise<void> {
    const pty = this.ptysById.get(ptyId)
    const agent = pty && commandMarkAgent(pty)
    if (!agent || isPaneHeldByRestart()) {
      return
    }
    if ((await this.readLaunchForeground(pty, agent)) === 'shell' && !isPaneHeldByRestart()) {
      // The hook server already recorded this exit, so no mark claims it here.
      this.retirePtyAgentLaunchAuthority(ptyId, false, true)
    }
  }

  /** Newer evidence (a finished command, a fresh launch) or a newer read outranks a shell found here. */
  private async readLaunchForeground(
    pty: RuntimePtyWorktreeRecord,
    agent: TuiAgent
  ): Promise<LaunchedAgentForeground> {
    const evidence = pty.launchEvidence
    const read = (pty.launchForegroundReads ?? 0) + 1
    pty.launchForegroundReads = read
    const foreground = await readForegroundPastSightings(pty, () =>
      this.readLaunchedAgentForeground(pty.ptyId, agent).catch(() => 'unknown' as const)
    )
    if (pty.launchEvidence !== evidence || this.ptysById.get(pty.ptyId) !== pty) {
      return 'unknown'
    }
    return foreground === 'shell' && pty.launchForegroundReads !== read ? 'unknown' : foreground
  }

  /** Watch a launched agent's composer and keep its launch in the daemon. */
  protected watchLaunchedAgent(pty: RuntimePtyWorktreeRecord, agent: TuiAgent | null): void {
    this.watchLaunchComposer(pty.ptyId, agent)
    this.armDaemonLaunchNote(pty)
  }

  /** Keep main's held launch in the daemon, which outlives main. */
  protected armDaemonLaunchNote(pty: RuntimePtyWorktreeRecord): void {
    const evidence = pty.launchEvidence
    if (evidence?.kind === 'held') {
      this.ptyController?.setLaunchNote?.(pty.ptyId, {
        arm: { launchToken: evidence.token, launchConfig: evidence.config }
      })
    }
  }

  protected abstract getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[]

  /** A command finished with no launch held; an earlier mark (a nested shell's) or an agent typed
   *  at the prompt may have left an agent's exit unproven. Runs per mark, so indexed reads only. */
  protected noticeLaunchlessCommandMark(ptyId: string, confirmedExit: boolean | undefined): void {
    const pty = this.ptysById.get(ptyId)
    if (!pty || !confirmedExit) {
      return
    }
    const recorded = pty.paneKey
    const paneKeys = new Set(recorded && parsePaneKey(recorded) ? [recorded] : [])
    for (const leaf of this.getLeavesForPty(ptyId)) {
      if (isValidTerminalTabId(leaf.tabId) && isTerminalLeafId(leaf.leafId)) {
        paneKeys.add(makePaneKey(leaf.tabId, leaf.leafId))
      }
    }
    for (const paneKey of paneKeys) {
      this.retireAgentHookCompatibilityAuthorityFn?.(paneKey, { launchRetired: true })
    }
  }

  /** The evidence and names of a finished launch; the daemon outlives main, so a reattach must not
   *  re-arm it. `noAgentInFront`: the shell was read in front, or the process is gone. */
  protected retireHeldLaunch(ptyId: string, noAgentInFront: boolean): void {
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      return
    }
    const evidence = pty.launchEvidence
    if (evidence && evidence.kind !== 'gone' && evidence.token) {
      this.ptyController?.setLaunchNote?.(ptyId, { retire: evidence.token })
    }
    retireLaunch(pty)
    const foregroundAgent = noAgentInFront ? null : pty.foregroundAgent
    const renamed =
      pty.launchAgent !== null ||
      pty.launchCommandAgent !== null ||
      pty.foregroundAgent !== foregroundAgent
    pty.launchAgent = null
    pty.launchCommandAgent = null
    pty.foregroundAgent = foregroundAgent
    if (renamed) {
      this.touchMobileSessionSnapshotsForPty(ptyId)
    }
  }

  /** An unretired note is held only while its agent still holds the foreground. Main can't tell when
   *  the host keeps no notes (an older daemon) or the foreground is unreadable (Windows). */
  protected recordReattachedLaunch(
    pty: RuntimePtyWorktreeRecord,
    incarnationId: PtyIncarnationId | undefined,
    note: DaemonLaunchNote | null | undefined,
    agent: TuiAgent | undefined
  ): void {
    if (recordReattachedLaunch(pty, incarnationId, note) && agent) {
      void this.checkReattachedLaunch(pty, note, agent)
    }
  }

  /** The host names the agent it started, though that launch may have finished. */
  private async checkReattachedLaunch(
    pty: RuntimePtyWorktreeRecord,
    note: DaemonLaunchNote | null | undefined,
    agent: TuiAgent
  ): Promise<void> {
    const foreground = await this.readLaunchForeground(pty, agent)
    if (foreground === 'shell') {
      this.retirePtyAgentLaunchAuthority(pty.ptyId, true, true)
    } else if (note && foreground === 'agent' && pty.launchAgent === agent) {
      holdLaunch(pty, pty.incarnationId, {
        agent,
        token: note.launchToken,
        config: note.launchConfig
      })
    }
  }
}
