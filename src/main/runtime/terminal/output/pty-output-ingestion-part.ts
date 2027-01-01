import type { ProcessedAgentStatusChunk } from '#shared/agent-status/transport/agent-status-osc'
import { advertisedUrlWatcher } from '../../../ports/advertised-url-watcher'
import type { PtyTransientFact } from '../../../providers/pty/events'
import { ObservedTerminalTitles } from './observed-terminal-titles'
import {
  type PreScannedPtyChunkOscTitles,
  preScanPtyChunkOscTitles
} from './pty-chunk-osc-title-prescan'
import { recordPtyExplicitAgentStatus } from './pty-explicit-agent-status'
import type { PtyOutputIngestion, PtyOutputIngestionDeps } from './pty-output-ingestion-contract'
import { SeededTerminalTitles } from './seeded-terminal-titles'
import { ShellCommandFinishes } from './shell-command-finishes'
import type { ShellCommandMarks } from './shell-command-marks'
import { observeTerminalInputScreen } from './terminal-input-screen-observation'
import { TerminalChunkTails } from './terminal-chunk-tails'
import { TerminalTitleTrackers } from './terminal-title-trackers'

export class PtyOutputIngestionPart implements PtyOutputIngestion {
  readonly seededTitles: SeededTerminalTitles

  private readonly shellCommandFinishes: ShellCommandFinishes
  private readonly shellCommandMarks: ShellCommandMarks
  private readonly chunkTails: TerminalChunkTails
  private readonly titles: ObservedTerminalTitles
  private readonly titleTrackers: TerminalTitleTrackers

  constructor(private readonly deps: PtyOutputIngestionDeps) {
    this.shellCommandFinishes = new ShellCommandFinishes(deps)
    this.shellCommandMarks = this.shellCommandFinishes.marks
    this.chunkTails = new TerminalChunkTails(deps, this.shellCommandMarks)
    this.titles = new ObservedTerminalTitles(deps)
    this.titleTrackers = new TerminalTitleTrackers(deps, this.titles, this.shellCommandMarks)
    this.seededTitles = createSeededTitles(deps, this.titleTrackers)
  }

  onPtyData(
    ptyId: string,
    data: string,
    at: number,
    sequenceChars = data.length,
    transformed = false
  ): number {
    const { records, output, screens, views, pruning } = this.deps
    if (!output.outputSequences.has(ptyId)) {
      // A new process can print before its spawn reply arrives.
      pruning().resetStateLeftByExitedProcess(ptyId)
    }
    // A later history overlay can include the very bytes we are about to write.
    const screen = screens.headlessRetention.attachScreens.get(ptyId)
    if (screen) {
      screens.seedHeadlessTerminal(ptyId, screen)
    }
    const outputSequence = output.outputSequences.advance(ptyId, sequenceChars)
    output.scanProviderModeTrackers(ptyId, data)
    const { cwd, cwdChanged } = records.terminalCwds.recordOutput(ptyId, data)
    const statusChunk = output.processAgentStatusOscForPty(ptyId, data)
    const escapeTail = output.escapeTails.advance(ptyId, data)
    const previousTitleTail = output.oscTitleTailOf(ptyId)
    const titleScan = preScanPtyChunkOscTitles(data, statusChunk.cleanData, previousTitleTail)
    output.setOscTitleTail(ptyId, titleScan.nextTitleScanTail || null)
    output.recentPtyOutputs.append(ptyId, data)
    // The ports list shows the address a dev server prints, not the one it is bound to.
    advertisedUrlWatcher.ingest(ptyId, data, at)
    // Decided now: by the time the queued write runs, the subscribers or the setting may have changed.
    const forwardQueryReplies = views.shouldAnswerQueriesForLiveChunk(ptyId)
    // Before the live bytes, which a late seed would overwrite.
    screens.maybeHydrateHeadlessFromRenderer(ptyId)
    screens.headlessLiveOutput.track(ptyId, data, outputSequence, forwardQueryReplies, {
      escapeTail,
      ...(titleScan.headlessOscTitle ? { oscTitle: titleScan.headlessOscTitle } : {})
    })
    observeTerminalInputScreen(
      records.terminalRunFacts,
      ptyId,
      screens.headlessTerminals.get(ptyId)
    )
    this.chunkTails.record(ptyId, data, at)
    this.applyTitlesAndStatus(ptyId, statusChunk, titleScan, previousTitleTail)
    output.terminalStreamConsumers.publish(
      ptyId,
      data,
      () => ({
        seq: outputSequence,
        rawLength: sequenceChars,
        ...(transformed ? { transformed: true } : {}),
        ...(cwdChanged && cwd !== null ? { cwd } : {})
      }),
      escapeTail
    )
    return outputSequence
  }

  /** Bytes are missing: everything that parses across chunks starts over, and the screen model is
   *  rebuilt from a snapshot or from what follows. */
  notePtyDataGap(ptyId: string, droppedChars = 0): void {
    const { records, output, screens } = this.deps
    if (droppedChars > 0) {
      // The daemon's snapshot counts the bytes it dropped, so skipping them would repeat live chunks.
      output.outputSequences.advance(ptyId, droppedChars)
    }
    this.chunkTails.noteGap(ptyId)
    output.forgetScanState(ptyId)
    records.terminalCwds.dropPartialReport(ptyId)
    screens.headlessRetention.dispose(ptyId)
    // The gap may hold the program's end, and the fresh parser no longer knows its records.
    const entry = output.titleTrackers.get(ptyId)
    if (entry && entry.programActivity !== null) {
      entry.tracker.endProgramActivity()
    }
    output.agentStatusPublisher.clearLiveFacet(ptyId)
  }

  /** A fact the daemon found in bytes it kept back. It arrives between chunks, so it goes out at once. */
  emitDaemonPtyTransientFact(ptyId: string, fact: PtyTransientFact): void {
    const { terminalSideEffects } = this.deps.output
    switch (fact.kind) {
      case 'command-finished':
        this.shellCommandMarks.noteFinished(ptyId, fact.exitCode)
        return
      case 'pr-link':
        terminalSideEffects.record(ptyId, { kind: 'pr-link', link: fact.link })
        return
      case 'bell':
      case '2031-subscribe':
      case '2031-unsubscribe':
      case 'foreground-changed':
        terminalSideEffects.record(ptyId, { kind: fact.kind })
    }
  }

  /** A title or bell Orca made up. It never reaches the escape scanner, which may hold half of a real title. */
  ingestSyntheticTitleFrame(ptyId: string, data: string): void {
    const entry = this.titleTrackers.getOrCreate(ptyId)
    entry.applyingChunk = true
    entry.chunkTouchedSessionTabs = false
    try {
      entry.tracker.applySyntheticTitleFrame(data)
    } finally {
      entry.applyingChunk = false
      this.deps.output.terminalSideEffects.flushPending(ptyId, entry)
    }
    if (entry.chunkTouchedSessionTabs) {
      this.deps.tabs.touchMobileSessionSnapshotsForPty(ptyId)
    }
  }

  /** While the daemon thins a terminal's output it finds bells and marks itself; scanning the rest
   *  here too would report them twice. Titles always stay with main. */
  setPtyTransientFactDelegation(
    ptyId: string,
    delegated: boolean,
    scanSeedAnsi?: string,
    mode2031PendingSubscribe?: true
  ): void {
    const { tracker } = this.titleTrackers.getOrCreate(ptyId)
    tracker.setTransientFactScanningSuppressed(delegated)
    if (!delegated && scanSeedAnsi) {
      // An escape split across the handoff must not ring or swallow a bell; titles never left main.
      tracker.handleChunk(scanSeedAnsi, { titleScanData: '', mode2031PendingSubscribe })
    }
  }

  clearAgentTitleAtShell(ptyId: string): Promise<void> {
    return this.shellCommandFinishes.clearAgentTitle(ptyId)
  }

  applyTrackedPtyTitle(...args: Parameters<PtyOutputIngestion['applyTrackedPtyTitle']>): boolean {
    return this.titles.apply(...args)
  }

  disposePtyTitleTracker(ptyId: string): void {
    this.titleTrackers.dispose(ptyId)
  }

  private applyTitlesAndStatus(
    ptyId: string,
    statusChunk: ProcessedAgentStatusChunk,
    { titleInput, titleEntries, cleanHasOscIntroducer }: PreScannedPtyChunkOscTitles,
    previousTitleTail: string | undefined
  ): void {
    const { records, output, input, tabs } = this.deps
    const { cleanData, payloads, programStatusPayloads, programActivity } = statusChunk
    const entry = this.titleTrackers.getOrCreate(ptyId)
    entry.applyingChunk = true
    entry.chunkTouchedSessionTabs = false
    try {
      for (const payload of payloads) {
        // The host running the program owns the rows its OSC 7501 records make.
        if (!programStatusPayloads?.has(payload)) {
          entry.pendingFacts.push({ kind: 'agent-status', payload })
        }
      }
      // A CLI's background PTY may have no pane key; its record can always be found.
      recordPtyExplicitAgentStatus(records.ptysById.get(ptyId), statusChunk)
      entry.tracker.handleChunk(cleanData, {
        titleScanData: titleInput,
        preScannedTitles: titleEntries,
        containsOscIntroducer: cleanHasOscIntroducer,
        programActivity
      })
      entry.commandCodeDetector?.observe(cleanData)
    } finally {
      entry.applyingChunk = false
      try {
        // Readers rely on this order: status, then titles, then the bell.
        output.emitTerminalAgentStatusEvents(ptyId, statusChunk)
        input.agentPromptLifecycles.restoreByteOrder(
          ptyId,
          titleInput,
          lastPayloadTitleOffset(statusChunk, previousTitleTail)
        )
      } finally {
        // Even after a throw: this chunk's facts must not go out with the next one.
        output.terminalSideEffects.flushPending(ptyId, entry)
      }
    }
    // A status change republishes through its own store; only a title needs this.
    if (entry.chunkTouchedSessionTabs) {
      tabs.touchMobileSessionSnapshotsForPty(ptyId)
    }
  }
}

/** Where the chunk's last status ended, counted in the title input, which starts with the carried tail. */
function lastPayloadTitleOffset(
  { lastPayloadCleanOffset }: ProcessedAgentStatusChunk,
  previousTitleTail: string | undefined
): number | null {
  return lastPayloadCleanOffset === null
    ? null
    : (previousTitleTail?.length ?? 0) + lastPayloadCleanOffset
}

function createSeededTitles(
  { records, agents, layout }: PtyOutputIngestionDeps,
  titleTrackers: TerminalTitleTrackers
): SeededTerminalTitles {
  return new SeededTerminalTitles({
    getPty: (ptyId) => records.ptysById.get(ptyId),
    getLeaves: (ptyId) => records.getLeavesForPty(ptyId),
    getOrCreateTracker: (ptyId) => titleTrackers.getOrCreate(ptyId).tracker,
    nextObservation: () => records.nextTitleObservationSequence(),
    setManagementTitle: (pty, title, observedAt) =>
      agents.setPtyManagementTitleFromObservedTitle(pty, title, observedAt),
    onChanged: (ptyId) => layout.markPaneLiveTitlesDirty(ptyId)
  })
}
