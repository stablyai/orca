import { TerminalCommandPaint, type CommandPaintMarks } from '../input/terminal-command-paint'
import { CommandFinishArbiter, commandMarkAgent } from './command-finish-arbiter'
import { isUserQuitExitStatus } from '../../../../shared/terminal/shell/user-quit-exit-status'
import {
  entersAlternateScreen,
  measureCommandRun
} from '../../../../shared/notifications/long-running-command'
import { notifyWorktreeActivity } from '../../../ipc/worktrees/git/worktree-activity-signal'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { OrcaRuntimeWithScheduleWaitBlockedCheck } from '../wait/terminal-wait-blocked-checks'
import type { PtyTransientFact } from '../../../providers/pty/events'
import type {
  TerminalSideEffectBatch,
  TerminalSideEffectFact
} from '../../../../shared/terminal/output/terminal-side-effect-facts'
import {
  detectAgentStatusFromTitle,
  normalizeTerminalTitle
} from '../../../../shared/agent-status/title/agent-title-status'
import { isCursorNativeAgentTitle } from '../../../../shared/agent-status/title/agent-title-core'
import {
  getLeafDisplayRecord,
  getPtyDisplayRecord,
  type TitleDisplayClear
} from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { TerminalTitleFactMeta } from '../../../../shared/terminal/output/terminal-output-side-effects'

export abstract class OrcaRuntimeWithEmitDaemonPtyTransientFact extends OrcaRuntimeWithScheduleWaitBlockedCheck {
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

  private readonly commandFinishes = new CommandFinishArbiter({
    agentFor: (ptyId) => {
      const pty = this.ptysById.get(ptyId)
      // A host that can never find the agent in front keeps every mark, as before.
      return pty && this.launchedAgentHostProvesAgent(ptyId) ? commandMarkAgent(pty) : null
    },
    incarnationOf: (ptyId) => this.ptysById.get(ptyId)?.incarnationId,
    readForeground: (ptyId, agent) => this.readCommandMarkForeground(ptyId, agent),
    finish: (ptyId, lanes) => {
      if (lanes.paint) {
        this.ptysById.get(ptyId)?.commandPaint?.settleHeldFinish(true)
      }
      if (lanes.authority) {
        this.applyShellCommandFinished(ptyId, lanes.authority.exitCode)
        // The command may have run git worktree add/remove; the repo's metadata backstop re-checks (throttled).
        notifyWorktreeActivity(this.ptysById.get(ptyId)?.worktreeId)
      }
    },
    dismiss: (ptyId, lanes) => {
      if (lanes.paint) {
        this.ptysById.get(ptyId)?.commandPaint?.settleHeldFinish(false)
      }
    }
  })

  /** An OSC 133;D: in a pane with an agent it counts once the foreground read finds the shell. */
  protected noteCommandFinished(ptyId: string, exitCode: number | null): void {
    this.commandFinishes.note(ptyId, { authority: { exitCode } })
  }

  protected noteCommandStarted(ptyId: string): void {
    this.commandFinishes.noteCommandStarted(ptyId, 'authority')
    // After the settle above: a mark it releases belongs to the command before this one.
    this.commandStartedAtByPtyId.set(ptyId, Date.now())
    this.alternateScreenCommandPtyIds.delete(ptyId)
  }

  /** When each PTY's running command started (OSC 133;C), until its finish mark or exit. */
  protected readonly commandStartedAtByPtyId = new Map<string, number>()
  /** PTYs whose running command entered the alternate screen; such a command was being driven, not awaited. */
  protected readonly alternateScreenCommandPtyIds = new Set<string>()

  /** Call after the chunk's markers: a chunk can start a command and enter its alternate screen. */
  protected noteCommandOutput(ptyId: string, data: string): void {
    if (
      this.commandStartedAtByPtyId.has(ptyId) &&
      !this.alternateScreenCommandPtyIds.has(ptyId) &&
      entersAlternateScreen(data)
    ) {
      this.alternateScreenCommandPtyIds.add(ptyId)
    }
  }

  protected noteCommandPaintMarks(ptyId: string, marks: CommandPaintMarks): void {
    if (marks.heldFinishStarted) {
      this.commandFinishes.noteCommandStarted(ptyId, 'paint')
    }
    if (marks.finishHeld) {
      this.commandFinishes.note(ptyId, { paint: true })
    }
  }

  private applyShellCommandFinished(ptyId: string, exitCode: number | null): void {
    // Before the probe the mark starts: its status tells a user's quit from a signal (#9827).
    const commandStartedAt = this.commandStartedAtByPtyId.get(ptyId)
    const run = measureCommandRun(commandStartedAt, this.alternateScreenCommandPtyIds.has(ptyId))
    const pty = this.ptysById.get(ptyId)
    // Read before retirePtyAgentLaunchAuthority clears the launch evidence.
    if (run && pty && commandMarkAgent(pty)) {
      run.agent = true
    }
    this.commandStartedAtByPtyId.delete(ptyId)
    this.alternateScreenCommandPtyIds.delete(ptyId)
    if (isUserQuitExitStatus(exitCode)) {
      for (const paneKey of this.collectAgentStatusPaneKeysForPty(ptyId)) {
        this.retireAgentHookCompatibilityAuthorityFn?.(paneKey, {
          userEnded: commandStartedAt ?? 0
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
    this.recordTerminalSideEffectFact(ptyId, {
      kind: 'command-finished',
      exitCode,
      ...(run ? { run } : {})
    })
    this.openCodeRunLifetime.onCommandFinished(ptyId, exitCode)
  }

  /** A transient fact the daemon detected while it held scan authority —
   *  emitted through the same fact channel as byte-scanned facts. Arrives
   *  between chunks, so recordTerminalSideEffectFact emits it immediately. */
  emitDaemonPtyTransientFact(ptyId: string, fact: PtyTransientFact): void {
    switch (fact.kind) {
      case 'bell':
        this.recordTerminalSideEffectFact(ptyId, { kind: 'bell' })
        return
      case 'command-finished':
        this.noteCommandFinished(ptyId, fact.exitCode)
        return
      case 'pr-link':
        this.recordTerminalSideEffectFact(ptyId, { kind: 'pr-link', link: fact.link })
        return
      case '2031-subscribe':
        this.recordTerminalSideEffectFact(ptyId, { kind: '2031-subscribe' })
        return
      case '2031-unsubscribe':
        this.recordTerminalSideEffectFact(ptyId, { kind: '2031-unsubscribe' })
        return
      case 'foreground-changed':
        this.recordTerminalSideEffectFact(ptyId, { kind: 'foreground-changed' })
    }
  }

  /** Input written for the CLI or another runtime client can start a command that prints nothing; the pane reads as after its own input. */
  noteRuntimeTerminalInput(ptyId: string): void {
    this.recordTerminalSideEffectFact(ptyId, { kind: 'foreground-changed', input: true })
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
    this.osc7ScanTailByPtyId.delete(ptyId)
    this.agentStatusOscProcessorsByPtyId.delete(ptyId)
    this.disposeHeadlessTerminal(ptyId)
  }

  // A backend-owned desktop retains a headless graph even with live document ports.
  private desktopTerminalConsumer?: boolean

  setDesktopTerminalConsumerAvailable(available: boolean): void {
    this.desktopTerminalConsumer = available
    this.setTerminalSideEffectConsumerAvailable(available)
  }

  protected setTerminalSideEffectConsumerAvailable(available: boolean): void {
    this.terminalSideEffectLocalConsumerAvailable =
      (this.desktopTerminalConsumer ?? available) && this.onTerminalSideEffects !== null
    this.refreshTerminalSideEffectConsumerAvailability()
  }

  /** Record one derived side-effect fact: batched per chunk while applying
   *  bytes, emitted immediately for between-chunk facts (stale-title timer). */
  protected recordTerminalSideEffectFact(ptyId: string, fact: TerminalSideEffectFact): void {
    if (!this.terminalSideEffectConsumerAvailable) {
      return
    }
    const entry = this.ptyTitleTrackersByPtyId.get(ptyId)
    if (entry?.applyingChunk) {
      entry.pendingFacts.push(fact)
      return
    }
    this.emitTerminalSideEffectBatch(ptyId, [fact])
  }

  protected emitTerminalSideEffectBatch(
    ptyId: string,
    facts: TerminalSideEffectFact[],
    options: { replay?: boolean } = {}
  ): void {
    if (!this.terminalSideEffectConsumerAvailable || facts.length === 0) {
      return
    }
    const batch: TerminalSideEffectBatch = {
      ptyId,
      seq: this.ptyOutputSequenceById.get(ptyId) ?? 0,
      facts,
      ...(options.replay ? { replay: true } : {}),
      ...this.resolveTerminalSideEffectAttribution(ptyId)
    }
    // The window's own feed carries no teammate's own terminal.
    if (this.terminalSideEffectLocalConsumerAvailable && this.isOwnerPtyId(ptyId)) {
      try {
        this.onTerminalSideEffects?.(batch)
      } catch (err) {
        console.error('[runtime] terminal side-effect listener threw', { ptyId, err })
      }
    }
    if (this.countTerminalSideEffectConsumingClientEventListeners() > 0) {
      this.emitClientEvent({ type: 'terminalSideEffects', batch })
    }
  }

  /** Same attribution resolution as emitTerminalAgentStatusEvents: prefer the
   *  first mounted leaf, fall back to the spawn-time PTY record binding. */
  protected resolveTerminalSideEffectAttribution(ptyId: string): {
    worktreeId?: string
    tabId?: string
    paneKey?: string
    connectionId?: string | null
  } {
    const pty = this.ptysById.get(ptyId)
    const connectionId = pty?.connectionId ?? null
    for (const leaf of this.getLeavesForPty(ptyId)) {
      return {
        worktreeId: leaf.worktreeId,
        tabId: leaf.tabId,
        paneKey: this.makeRuntimePaneKey(leaf),
        connectionId
      }
    }
    const recorded = this.paneOfPty(pty)
    if (pty && recorded.paneKey) {
      return {
        worktreeId: pty.worktreeId,
        ...(recorded.tabId ? { tabId: recorded.tabId } : {}),
        paneKey: recorded.paneKey,
        connectionId
      }
    }
    return {}
  }

  /** Title-only replay batch for renderer (re)attach — the no-attention-replay
   *  rule: snapshots restore title state, never historical bells/completions. */
  getTerminalSideEffectSnapshot(ptyId: string): TerminalSideEffectBatch | null {
    const tracker = this.ptyTitleTrackersByPtyId.get(ptyId)?.tracker
    const recordTitle = this.ptysById.get(ptyId)?.lastOscTitle
    const normalizedTitle = tracker?.getLastNormalizedTitle() ?? null
    // Why: a record-fallback snapshot must not replay the bare cursor-agent literal over a
    // tracker title Orca synthesized from hooks — but with no tracker title it is the pane's
    // only Cursor identity, so restored/mobile tabs keep it (#10258).
    const rawTitle =
      recordTitle && (normalizedTitle === null || !isCursorNativeAgentTitle(recordTitle))
        ? recordTitle
        : null
    if (normalizedTitle === null && !rawTitle) {
      return null
    }
    return {
      ptyId,
      seq: this.ptyOutputSequenceById.get(ptyId) ?? 0,
      replay: true,
      facts: [
        {
          kind: 'title',
          normalizedTitle: normalizedTitle ?? normalizeTerminalTitle(rawTitle!),
          rawTitle: rawTitle ?? normalizedTitle!
        }
      ],
      ...this.resolveTerminalSideEffectAttribution(ptyId)
    }
  }

  /** Raw last title from main's tracked PTY/leaf records — the title surface
   *  the tracker (live bytes + synthetic frames) keeps current. */
  protected getTrackedRawTitleForPty(ptyId: string): string | null {
    const recordTitle = this.ptysById.get(ptyId)?.lastOscTitle
    if (recordTitle) {
      return recordTitle
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      if (leaf.lastOscTitle) {
        return leaf.lastOscTitle
      }
    }
    return null
  }

  /** The same title for main's synthetic title producer, which must see its own frames. */
  getTrackedPtyTitle(ptyId: string): string | null {
    return this.getTrackedRawTitleForPty(ptyId)
  }

  protected isLiveCursorNativeTitle(rawTitle: string, meta?: TerminalTitleFactMeta): boolean {
    return isCursorNativeAgentTitle(rawTitle) && meta?.staleWorkingTitleClear !== true
  }

  /** Display fallback for identities intentionally omitted from liveness records. */
  protected getTrackedDisplayTitleForPty(ptyId: string): string | null {
    return (
      this.getPtyTitleDisplayClear(ptyId)?.title ??
      this.getTrackedRawTitleForPty(ptyId) ??
      this.ptyTitleTrackersByPtyId.get(ptyId)?.tracker.getLastNormalizedTitle() ??
      null
    )
  }

  /** The stale-working timer's display-only clear of this PTY's native title, while it stands. */
  protected getPtyTitleDisplayClear(ptyId: string | null | undefined): TitleDisplayClear | null {
    const clear = ptyId ? this.ptysById.get(ptyId)?.titleDisplayClear : null
    return clear ? { ...clear, status: detectAgentStatusFromTitle(clear.title) } : null
  }

  protected getPtyDisplayRecord(pty: RuntimePtyWorktreeRecord): RuntimePtyWorktreeRecord {
    return getPtyDisplayRecord(pty, this.getPtyTitleDisplayClear(pty.ptyId))
  }

  protected getLeafDisplayRecord(leaf: RuntimeLeafRecord): RuntimeLeafRecord {
    return getLeafDisplayRecord(leaf, this.getPtyTitleDisplayClear(leaf.ptyId))
  }
}
