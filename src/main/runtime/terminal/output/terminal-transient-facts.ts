import { TerminalCommandPaint } from '../input/terminal-command-paint'
import { TerminalAgentStatusPublisher } from './terminal-derived-agent-facts'
import { TerminalPaneAttribution } from './terminal-pane-attribution'
import { isUserQuitExitStatus } from '../../../../shared/terminal/shell/user-quit-exit-status'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { StopMoment } from '../../session-lifecycle/chat-agent-watchdog/agent-process-start-order'
import { OrcaRuntimeWithOnPtyData } from './pty-output-ingestion'
import type { PtyTransientFact } from '../../../providers/pty/events'
import type { TerminalSideEffectBatch } from '../../../../shared/terminal/output/terminal-side-effect-facts'
import { isCursorNativeAgentTitle } from '../../../../shared/agent-status/title/agent-title-core'
import type { TerminalTitleFactMeta } from '../../../../shared/terminal/output/terminal-output-side-effects'
import { TrackedTerminalTitles } from './tracked-terminal-titles'
import { TerminalSideEffects } from './terminal-side-effects'
import { ShellCommandMarks } from './shell-command-marks'

/** `markedAt`: when the finish mark arrived in the PTY stream, before the arbiter's foreground read held it. */
export type ShellCommandFinish = [ptyId: string, exitCode: number | null, markedAt: StopMoment]

export abstract class OrcaRuntimeWithEmitDaemonPtyTransientFact extends OrcaRuntimeWithOnPtyData {
  abstract getAgentStatusTerminalHandleForPaneKey(paneKey: string): string | undefined
  protected abstract retirePtyAgentLaunchAuthority(ptyId: string, confirmedExit?: boolean): void
  protected abstract clearAgentTitleAtShell(ptyId: string): Promise<void>
  abstract readCommandMarkForeground(
    ptyId: string,
    agent: TuiAgent
  ): Promise<LaunchedAgentForeground>
  abstract launchedAgentHostProvesAgent(ptyId: string): boolean
  protected abstract collectAgentStatusPaneKeysForPty(ptyId: string): Set<string>
  protected abstract recheckHookAgentPresenceForPty(
    ptyId: string,
    exitedSince?: number
  ): Promise<'live' | 'unverifiable' | 'exited' | null>

  protected readonly paneAttribution = new TerminalPaneAttribution({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getLeaves: (ptyId) => this.getLeavesForPty(ptyId),
    paneKeyOf: (leaf) => this.makeRuntimePaneKey(leaf),
    paneOf: (pty) => this.paneOfPty(pty),
    terminalHandleOf: (paneKey) => this.getAgentStatusTerminalHandleForPaneKey(paneKey),
    hasStatusListener: () => Boolean(this.onTerminalAgentStatus)
  })

  protected readonly terminalTitles = new TrackedTerminalTitles({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getLeaves: (ptyId) => this.getLeavesForPty(ptyId),
    getTracker: (ptyId) => this.ptyTitleTrackersByPtyId.get(ptyId)?.tracker
  })

  protected readonly terminalSideEffects = new TerminalSideEffects({
    trackers: () => this.ptyTitleTrackersByPtyId,
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
    paneOf: (ptyId) => this.paneAttribution.sideEffectPane(ptyId),
    isOwnerPtyId: (ptyId) => this.isOwnerPtyId(ptyId),
    getLocalListener: () => this.onTerminalSideEffects,
    onAgentGone: (ptyId) => this.orchestrationMailboxPointerDelivery.holds.forgetPty(ptyId),
    countClientListeners: () => this.countTerminalSideEffectConsumingClientEventListeners(),
    emitClientEvent: (event) => this.emitClientEvent(event)
  })

  protected readonly agentStatusPublisher = new TerminalAgentStatusPublisher({
    hasPty: (ptyId) => this.ptysById.has(ptyId),
    targetsOf: (ptyId) => this.paneAttribution.statusTargets(ptyId),
    isStoppedReversibly: (ptyId) => this.isStoppedReversibly(ptyId),
    recordPromptLifecycle: (ptyId, status) => this.agentPromptLifecycles.record(ptyId, status),
    statusListener: () => this.onTerminalAgentStatus,
    facetListener: () => this.onTerminalProgramStatusFacet
  })

  protected emitTerminalAgentStatusEvents(
    ...args: Parameters<TerminalAgentStatusPublisher['publish']>
  ): void {
    this.agentStatusPublisher.publish(...args)
  }

  protected isStoppedReversibly(ptyId: string): boolean {
    return this.intentionalPtyStops
      .claimExit(ptyId, this.ptysById.get(ptyId)?.incarnationId)
      .includes('reversible')
  }

  protected readonly shellCommandMarks = new ShellCommandMarks({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    hostProvesAgent: (ptyId) => this.launchedAgentHostProvesAgent(ptyId),
    readForeground: (ptyId, agent) => this.readCommandMarkForeground(ptyId, agent),
    markedAt: (exitCode) => this.finishMarkMoment(exitCode),
    onStarted: (ptyId) => this.onShellCommandStarted(ptyId),
    onFinished: (ptyId, exitCode, startedAt, markedAt) =>
      this.applyShellCommandFinished(ptyId, exitCode, startedAt, markedAt)
  })

  /** When a finish mark arrived, for the runtimes that order process starts against it. */
  protected finishMarkMoment(_exitCode: number | null): StopMoment {
    return {}
  }

  private applyShellCommandFinished(
    ptyId: string,
    exitCode: number | null,
    startedAt: number | undefined,
    markedAt: StopMoment
  ): void {
    if (isUserQuitExitStatus(exitCode)) {
      for (const paneKey of this.collectAgentStatusPaneKeysForPty(ptyId)) {
        this.retireAgentHookCompatibilityAuthorityFn?.(paneKey, {
          userEnded: startedAt ?? 0
        })
      }
    }
    // Why the agent: a title the shell or user set can name one too, and it must stay.
    if (this.getPaneTerminalAgent(ptyId) !== null) {
      void this.clearAgentTitleAtShell(ptyId)
    }
    // A backgrounded pane's mark proves its agent's exit as a foreground pane's does.
    void this.recheckHookAgentPresenceForPty(ptyId)
    this.retirePtyAgentLaunchAuthority(ptyId, true)
    this.releaseScreenIdle(ptyId, null)
    this.terminalSideEffects.record(ptyId, { kind: 'command-finished', exitCode })
    this.openCodeRunLifetime.onCommandFinished(ptyId, exitCode)
    this.onShellCommandFinished(ptyId, exitCode, markedAt)
  }

  /** A shell in this pane started a command (OSC 133;C). */
  protected onShellCommandStarted(_ptyId: string): void {}

  /** A shell in this pane finished a command; a chat's watchdog reads it as its agent's exit. */
  protected onShellCommandFinished(..._finish: ShellCommandFinish): void {}

  /** A transient fact the daemon detected while it held scan authority —
   *  emitted through the same fact channel as byte-scanned facts. Arrives
   *  between chunks, so terminalSideEffects emits it immediately. */
  emitDaemonPtyTransientFact(ptyId: string, fact: PtyTransientFact): void {
    switch (fact.kind) {
      case 'bell':
        this.terminalSideEffects.record(ptyId, { kind: 'bell' })
        return
      case 'command-finished':
        this.shellCommandMarks.noteFinished(ptyId, fact.exitCode)
        return
      case 'pr-link':
        this.terminalSideEffects.record(ptyId, { kind: 'pr-link', link: fact.link })
        return
      case '2031-subscribe':
        this.terminalSideEffects.record(ptyId, { kind: '2031-subscribe' })
        return
      case '2031-unsubscribe':
        this.terminalSideEffects.record(ptyId, { kind: '2031-unsubscribe' })
        return
      case 'foreground-changed':
        this.terminalSideEffects.record(ptyId, { kind: 'foreground-changed' })
    }
  }

  /** Input written for the CLI or another runtime client can start a command that prints nothing; the pane reads as after its own input. */
  noteRuntimeTerminalInput(ptyId: string): void {
    this.terminalSideEffects.record(ptyId, { kind: 'foreground-changed', input: true })
  }

  /** Output gaps reset every cross-chunk parser carry and the headless mirror; rebuild from delivered suffix or snapshot instead of parsing discontinuous escapes. */
  notePtyDataGap(ptyId: string, droppedChars = 0): void {
    if (droppedChars > 0) {
      // Why: the daemon snapshot's seq counts bytes its monitoring stream
      // dropped. Advancing without parsing preserves that absolute domain so
      // post-snapshot live chunks can be reconciled instead of duplicated.
      const outputSequence = (this.ptyOutputSequenceById.get(ptyId) ?? 0) + droppedChars
      this.ptyOutputSequenceById.set(ptyId, outputSequence)
    }
    const pty = this.getOrCreatePtyWorktreeRecord(ptyId)
    if (pty) {
      pty.tailPendingAnsi = ''
      // Before any output, too: a gap ahead of the reattach fence still rules out its vouch.
      pty.commandPaint ??= new TerminalCommandPaint()
      pty.commandPaint.noteGap()
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      leaf.tailPendingAnsi = ''
    }
    this.oscTitleScanTailByPtyId.delete(ptyId)
    this.clearPtyEscapeTail(ptyId)
    this.terminalCwds.dropPartialReport(ptyId)
    this.agentStatusOscProcessorsByPtyId.delete(ptyId)
    this.headlessRetention.dispose(ptyId)
    // The gap may hold the program's end, and the fresh parser no longer knows its records.
    const entry = this.ptyTitleTrackersByPtyId.get(ptyId)
    if (entry && entry.programActivity !== null) {
      entry.tracker.endProgramActivity()
    }
    this.agentStatusPublisher.clearLiveFacet(ptyId)
  }

  setDesktopTerminalConsumerAvailable(available: boolean): void {
    this.terminalSideEffects.setDesktopConsumerAvailable(available)
  }

  getTerminalSideEffectSnapshot(ptyId: string): TerminalSideEffectBatch | null {
    return this.terminalSideEffects.titleSnapshot(ptyId)
  }

  /** The same title for main's synthetic title producer, which must see its own frames. */
  getTrackedPtyTitle(ptyId: string): string | null {
    return this.terminalTitles.raw(ptyId)
  }

  protected isLiveCursorNativeTitle(rawTitle: string, meta?: TerminalTitleFactMeta): boolean {
    return isCursorNativeAgentTitle(rawTitle) && meta?.staleWorkingTitleClear !== true
  }
}
