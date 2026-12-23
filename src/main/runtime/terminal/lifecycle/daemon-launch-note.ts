import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { DaemonLaunchNote } from '../../../daemon/protocol/daemon-launch-note-protocol'
import type { ExactAgentName, LaunchedAgentForeground } from '../wait/launched-agent-foreground'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import {
  clearRetiredPtyLaunchIdentity,
  clearSnapshottedRetiredPtyAgentIdentity,
  getPtyForegroundObservationGen,
  notePtyForegroundAgentObserved,
  snapshotPtyAgentIdentity,
  type PtyAgentIdentitySnapshot
} from './retired-pty-agent-identity'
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
import { OrcaRuntimeWithInvalidateAllHandlesForPty } from './pty-handle-invalidation'

/** Main's admitted launch, kept in the daemon so a reattach after a main restart can re-arm it. */
export abstract class OrcaRuntimeWithDaemonLaunchNote extends OrcaRuntimeWithInvalidateAllHandlesForPty {
  abstract readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent | null,
    exact?: ExactAgentName
  ): Promise<LaunchedAgentForeground>

  protected abstract watchLaunchComposer(ptyId: string, agent: TuiAgent | null): void

  private readonly reattachProbeGenByPty = new WeakMap<RuntimePtyWorktreeRecord, number>()
  private readonly exitProbeGenByPty = new WeakMap<RuntimePtyWorktreeRecord, number>()

  protected recordForegroundAgentObservation(
    pty: RuntimePtyWorktreeRecord,
    agent: TerminalAgent
  ): void {
    pty.foregroundAgent = agent
    notePtyForegroundAgentObserved(pty)
  }

  protected clearLaunchlessRetiredForeground(
    pty: RuntimePtyWorktreeRecord,
    confirmedExit: boolean | undefined,
    shell: boolean
  ): void {
    if (
      (confirmedExit === undefined || (confirmedExit === true && shell)) &&
      pty.foregroundAgent !== null
    ) {
      pty.foregroundAgent = null
      this.touchMobileSessionSnapshotsForPty(pty.ptyId)
    }
  }

  private nextReattachProbeGen(pty: RuntimePtyWorktreeRecord): number {
    const next = (this.reattachProbeGenByPty.get(pty) ?? 0) + 1
    this.reattachProbeGenByPty.set(pty, next)
    return next
  }

  private nextExitProbeGen(pty: RuntimePtyWorktreeRecord): number {
    const next = (this.exitProbeGenByPty.get(pty) ?? 0) + 1
    this.exitProbeGenByPty.set(pty, next)
    return next
  }

  protected clearRetiredPtyLaunchIdentity(
    pty: RuntimePtyWorktreeRecord,
    confirmedExit: boolean | undefined,
    shellProven = false
  ): void {
    if (clearRetiredPtyLaunchIdentity(pty, confirmedExit, shellProven)) {
      this.touchMobileSessionSnapshotsForPty(pty.ptyId)
    }
  }

  protected retireExitedPtyAgent(ptyId: string, isPaneHeldByRestart: () => boolean): void {
    if (isPaneHeldByRestart()) {
      return
    }
    const pty = this.ptysById.get(ptyId)
    if (!pty || (!pty.launchAgent && !pty.launchCommandAgent && !pty.foregroundAgent)) {
      return
    }
    const agent =
      pty.launchAgent ??
      pty.launchCommandAgent ??
      (pty.foregroundAgent && isTuiAgent(pty.foregroundAgent) ? pty.foregroundAgent : null)
    if (!agent) {
      return
    }
    void this.checkExitedAgentShell(
      pty,
      pty.incarnationId,
      pty.launchEvidence,
      agent,
      snapshotPtyAgentIdentity(pty),
      getPtyForegroundObservationGen(pty),
      this.nextExitProbeGen(pty),
      this.reattachProbeGenByPty.get(pty) ?? 0,
      isPaneHeldByRestart
    )
  }

  private async checkExitedAgentShell(
    pty: RuntimePtyWorktreeRecord,
    incarnationId: PtyIncarnationId | null,
    evidence: LaunchEvidence | undefined,
    agent: TuiAgent,
    snapshot: PtyAgentIdentitySnapshot,
    foregroundGen: number,
    exitGen: number,
    reattachGen: number,
    isPaneHeldByRestart: () => boolean
  ): Promise<void> {
    const proof: ExactAgentName = { named: false }
    const foreground = await this.readLaunchedAgentForeground(pty.ptyId, agent, proof).catch(
      () => 'unknown' as const
    )
    if (
      foreground !== 'shell' ||
      proof.freshShell === false ||
      this.exitProbeGenByPty.get(pty) !== exitGen ||
      (this.reattachProbeGenByPty.get(pty) ?? 0) !== reattachGen ||
      isPaneHeldByRestart() ||
      this.ptysById.get(pty.ptyId) !== pty ||
      pty.incarnationId !== incarnationId ||
      pty.launchEvidence !== evidence ||
      pty.launchAgent !== snapshot.launchAgent ||
      pty.launchCommandAgent !== snapshot.launchCommandAgent ||
      pty.foregroundAgent !== snapshot.foregroundAgent ||
      getPtyForegroundObservationGen(pty) !== foregroundGen
    ) {
      return
    }
    this.retireHeldLaunch(pty.ptyId)
    if (clearSnapshottedRetiredPtyAgentIdentity(pty, snapshot, foregroundGen)) {
      this.touchMobileSessionSnapshotsForPty(pty.ptyId)
    }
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

  /** A finished command or confirmed exit; the daemon outlives main, so a reattach must not re-arm it. */
  protected retireHeldLaunch(ptyId: string): RuntimePtyWorktreeRecord | undefined {
    const pty = this.ptysById.get(ptyId)
    if (pty?.launchEvidence?.kind === 'held') {
      this.ptyController?.setLaunchNote?.(ptyId, { retire: pty.launchEvidence.token })
    }
    if (pty) {
      retireLaunch(pty)
    }
    return pty
  }

  /** An unretired note is held only while its agent still holds the foreground. Main can't tell when
   *  the host keeps no notes (an older daemon) or the foreground is unreadable (Windows). */
  protected recordReattachedLaunch(
    pty: RuntimePtyWorktreeRecord,
    incarnationId: PtyIncarnationId | undefined,
    note: DaemonLaunchNote | null | undefined,
    agent: TuiAgent | undefined
  ): void {
    const probeGen = this.nextReattachProbeGen(pty)
    const wasAlreadyGone =
      incarnationId !== undefined &&
      pty.launchEvidence?.kind === 'gone' &&
      pty.launchEvidence.incarnationId === incarnationId
    const pending = recordReattachedLaunch(pty, incarnationId, note)
    if (wasAlreadyGone) {
      const probeAgent =
        (agent && pty.launchAgent === agent ? agent : null) ??
        pty.launchAgent ??
        pty.launchCommandAgent ??
        (pty.foregroundAgent && isTuiAgent(pty.foregroundAgent) ? pty.foregroundAgent : null)
      if (incarnationId && probeAgent && pty.launchEvidence) {
        void this.checkRetiredReattachShell(
          pty,
          pty.launchEvidence,
          incarnationId,
          probeAgent,
          probeGen
        )
      }
      return
    }
    if (pending && note && incarnationId && agent) {
      void this.checkReattachedLaunch(pty, pending, incarnationId, note, agent, probeGen)
    } else if (
      note === null &&
      incarnationId &&
      agent &&
      pty.launchAgent === agent &&
      pty.launchEvidence?.kind === 'gone'
    ) {
      void this.checkRetiredReattachShell(pty, pty.launchEvidence, incarnationId, agent, probeGen)
    }
  }

  private async checkRetiredReattachShell(
    pty: RuntimePtyWorktreeRecord,
    evidence: LaunchEvidence,
    incarnationId: PtyIncarnationId,
    agent: TuiAgent,
    probeGen: number
  ): Promise<void> {
    const snapshot = snapshotPtyAgentIdentity(pty)
    const foregroundGen = getPtyForegroundObservationGen(pty)
    const exitGen = this.exitProbeGenByPty.get(pty) ?? 0
    const proof: ExactAgentName = { named: false }
    const foreground = await this.readLaunchedAgentForeground(pty.ptyId, agent, proof).catch(
      () => 'unknown' as const
    )
    if (
      foreground !== 'shell' ||
      proof.freshShell === false ||
      this.reattachProbeGenByPty.get(pty) !== probeGen ||
      (this.exitProbeGenByPty.get(pty) ?? 0) !== exitGen ||
      getPtyForegroundObservationGen(pty) !== foregroundGen ||
      pty.launchEvidence !== evidence ||
      this.ptysById.get(pty.ptyId) !== pty ||
      pty.incarnationId !== incarnationId
    ) {
      return
    }
    if (clearSnapshottedRetiredPtyAgentIdentity(pty, snapshot, foregroundGen)) {
      this.touchMobileSessionSnapshotsForPty(pty.ptyId)
    }
  }

  private async checkReattachedLaunch(
    pty: RuntimePtyWorktreeRecord,
    pending: LaunchEvidence,
    incarnationId: PtyIncarnationId,
    note: DaemonLaunchNote,
    agent: TuiAgent,
    probeGen: number
  ): Promise<void> {
    const snapshot = snapshotPtyAgentIdentity(pty)
    const foregroundGen = getPtyForegroundObservationGen(pty)
    const exitGen = this.exitProbeGenByPty.get(pty) ?? 0
    const proof: ExactAgentName = { named: false }
    const foreground = await this.readLaunchedAgentForeground(pty.ptyId, agent, proof).catch(
      () => 'unknown' as const
    )
    // Newer evidence (a later attach, a finished command, a fresh launch) outranks this read.
    if (
      this.reattachProbeGenByPty.get(pty) !== probeGen ||
      pty.launchEvidence !== pending ||
      this.ptysById.get(pty.ptyId) !== pty ||
      pty.incarnationId !== incarnationId
    ) {
      return
    }
    if (foreground === 'shell' && (this.exitProbeGenByPty.get(pty) ?? 0) === exitGen) {
      this.ptyController?.setLaunchNote?.(pty.ptyId, { retire: note.launchToken })
      retireLaunch(pty)
      if (
        proof.freshShell !== false &&
        clearSnapshottedRetiredPtyAgentIdentity(pty, snapshot, foregroundGen)
      ) {
        this.touchMobileSessionSnapshotsForPty(pty.ptyId)
      }
    } else if (foreground === 'agent' && pty.launchAgent === agent) {
      holdLaunch(pty, incarnationId, { agent, token: note.launchToken, config: note.launchConfig })
    }
  }
}
