import type { ClaudeTerminalEvidence } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-terminal-interrupt'
import { getDecorativeTitleGateKey } from '#shared/agent-status/title/agent-decorative-title-signature'
import {
  type AgentStatus,
  isCursorNativeAgentTitle
} from '#shared/agent-status/title/agent-title-core'
import { detectAgentStatusFromTitle } from '#shared/agent-status/title/agent-title-status'
import { hermesNativeTitleStatus } from '#shared/agent-status/title/providers/hermes-terminal-title'
import { jcodePaneTitleStatus } from '#shared/agent-status/title/providers/jcode-terminal-title'
import type {
  ProcessedAgentStatusChunk,
  createAgentStatusOscProcessor
} from '#shared/agent-status/transport/agent-status-osc'
import { createTerminalAgentStatusProcessor } from '#shared/program-status/terminal-agent-status-processor'
import type { TerminalSideEffectBatch } from '#shared/terminal/output/terminal-side-effect-facts'
import type { TerminalTitleFactMeta } from '#shared/terminal/output/terminal-output-side-effects'
import type { TerminalKittyKeyboardModeTracker } from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import type { RuntimePtyTitleTrackerEntry } from '../records/runtime-terminal-state-records'
import {
  reattachedPaintEntry,
  reattachedPaintLedger,
  retainedFrameIsProven
} from '../wait/reattached-paint-ledger'
import type { CommandCodeCompletion } from './command-code-completion'
import { type PreScannedEscapeBoundary, PtyEscapeTails } from './pty-escape-tails'
import { PtyOutputSequences } from './pty-output-sequences'
import { RecentPtyOutputs } from './recent-pty-outputs'
import {
  type RuntimeTerminalDataMeta,
  RuntimeTerminalStreamConsumers
} from './runtime-terminal-stream-consumers'
import { restoredTerminalTailSeedAllowed } from './tail/terminal-tail-restore-seed'
import { terminalLastOutput } from './tail/terminal-tail-read'
import type { TerminalAgentStatusPublisher } from './terminal-derived-agent-facts'
import type { TerminalOutput, TerminalOutputDeps } from './terminal-output-contract'
import { createTerminalOutputPublishers } from './terminal-output-publishers'
import { TerminalPublishedOutputRings } from './terminal-published-output-ring'
import type { TerminalSideEffects } from './terminal-side-effects'

export class TerminalOutputPart implements TerminalOutput {
  readonly terminalStreamConsumers = new RuntimeTerminalStreamConsumers()
  /** Startup bytes kept for a draft paste that subscribes after the ready marker. */
  readonly recentPtyOutputs = new RecentPtyOutputs()
  readonly outputSequences = new PtyOutputSequences()
  /** Headless emulation and renderer delivery share one partial-escape tail per PTY. */
  readonly escapeTails = new PtyEscapeTails()
  readonly terminalSideEffects: TerminalSideEffects
  readonly agentStatusPublisher: TerminalAgentStatusPublisher
  readonly commandCodeCompletion: CommandCodeCompletion

  /** Attaches in flight per PTY: a pane's and main's own can overlap. */
  private readonly firstAttaches = new Map<string, number>()
  private readonly publishedOutputRings = new TerminalPublishedOutputRings()
  private readonly providerModeTrackersByPtyId = new Map<string, TerminalKittyKeyboardModeTracker>()
  // OSC 9999 status frames can span PTY chunks.
  private readonly agentStatusOscProcessorsByPtyId = new Map<
    string,
    ReturnType<typeof createAgentStatusOscProcessor>
  >()
  // Every title is tracked in order, so a coalesced working-to-idle change is still seen (#1083).
  private readonly ptyTitleTrackersByPtyId = new Map<string, RuntimePtyTitleTrackerEntry>()
  // An OSC title can span chunks, SSH's buffering included.
  private readonly oscTitleScanTailByPtyId = new Map<string, string>()

  constructor(private readonly deps: TerminalOutputDeps) {
    const publishers = createTerminalOutputPublishers(
      deps,
      this.ptyTitleTrackersByPtyId,
      this.outputSequences
    )
    this.terminalSideEffects = publishers.terminalSideEffects
    this.agentStatusPublisher = publishers.agentStatusPublisher
    this.commandCodeCompletion = publishers.commandCodeCompletion
  }

  get titleTrackers(): ReadonlyMap<string, RuntimePtyTitleTrackerEntry> {
    return this.ptyTitleTrackersByPtyId
  }

  setTitleTracker(ptyId: string, entry: RuntimePtyTitleTrackerEntry): void {
    this.ptyTitleTrackersByPtyId.set(ptyId, entry)
  }

  forgetTitleTracker(ptyId: string): void {
    this.ptyTitleTrackersByPtyId.delete(ptyId)
  }

  modeTrackerOf(ptyId: string): TerminalKittyKeyboardModeTracker | undefined {
    return this.providerModeTrackersByPtyId.get(ptyId)
  }

  adoptModeTracker(ptyId: string, tracker: TerminalKittyKeyboardModeTracker): void {
    this.providerModeTrackersByPtyId.set(ptyId, tracker)
  }

  forgetModeTracker(ptyId: string): void {
    this.providerModeTrackersByPtyId.delete(ptyId)
  }

  scanProviderModeTrackers(ptyId: string, data: string): void {
    this.providerModeTrackersByPtyId.get(ptyId)?.scan(data)
    this.deps.screens().providerBuffers.scanLiveModes(ptyId, data)
  }

  oscTitleTailOf(ptyId: string): string | undefined {
    return this.oscTitleScanTailByPtyId.get(ptyId)
  }

  setOscTitleTail(ptyId: string, tail: string | null): void {
    if (tail === null) {
      this.oscTitleScanTailByPtyId.delete(ptyId)
    } else {
      this.oscTitleScanTailByPtyId.set(ptyId, tail)
    }
  }

  forgetScanState(ptyId: string): void {
    this.oscTitleScanTailByPtyId.delete(ptyId)
    this.escapeTails.clear(ptyId)
    this.agentStatusOscProcessorsByPtyId.delete(ptyId)
  }

  processAgentStatusOscForPty(ptyId: string, data: string): ProcessedAgentStatusChunk {
    let processor = this.agentStatusOscProcessorsByPtyId.get(ptyId)
    if (!processor) {
      processor = createTerminalAgentStatusProcessor()
      this.agentStatusOscProcessorsByPtyId.set(ptyId, processor)
    }
    return processor(data)
  }

  /** The escape boundary the just-finished `onPtyData` scanned for this chunk; read once. */
  consumeLastPtyEscapeBoundary(ptyId: string, data: string): PreScannedEscapeBoundary | undefined {
    return this.escapeTails.consumeLastBoundary(ptyId, data)
  }

  emitTerminalAgentStatusEvents(
    ...args: Parameters<TerminalAgentStatusPublisher['publish']>
  ): void {
    this.agentStatusPublisher.publish(...args)
  }

  setDesktopTerminalConsumerAvailable(available: boolean): void {
    this.terminalSideEffects.setDesktopConsumerAvailable(available)
  }

  getTerminalSideEffectSnapshot(ptyId: string): TerminalSideEffectBatch | null {
    return this.terminalSideEffects.titleSnapshot(ptyId)
  }

  isMode2031Subscribed(ptyId: string): boolean {
    return this.terminalSideEffects.isMode2031Subscribed(ptyId)
  }

  /** The raw title, for main's synthetic title producer, which must see its own frames. */
  getTrackedPtyTitle(ptyId: string): string | null {
    return this.deps.records.terminalTitles.raw(ptyId)
  }

  isLiveCursorNativeTitle(rawTitle: string, meta?: TerminalTitleFactMeta): boolean {
    return isCursorNativeAgentTitle(rawTitle) && meta?.staleWorkingTitleClear !== true
  }

  makeDecorativeTitleGateKey(rawTitle: string, normalizedTitle: string): string {
    return getDecorativeTitleGateKey(rawTitle, normalizedTitle)
  }

  /** The program's own OSC 7501 activity while it reports one, else what the title glyph says. */
  classifyPtyTitleStatus(ptyId: string, rawTitle: string): AgentStatus | null {
    const agent = this.deps.agents().getPaneTerminalAgent(ptyId)
    return (
      this.ptyTitleTrackersByPtyId.get(ptyId)?.programActivity ??
      hermesNativeTitleStatus(rawTitle, agent) ??
      jcodePaneTitleStatus(rawTitle, agent) ??
      detectAgentStatusFromTitle(rawTitle)
    )
  }

  onTitleAgentStatusChanged(): void {
    this.deps.events.worktreeRowsChanges?.changed()
  }

  observeClaudeTerminalEvidence(ptyId: string, evidence: ClaudeTerminalEvidence): void {
    const { records, host } = this.deps
    const report = host.inputs.onClaudeTerminalEvidence
    if (!report || records.ptysById.get(ptyId)?.connectionId) {
      return
    }
    for (const paneKey of records.ptyPaneKeys.collect(ptyId)) {
      report(paneKey, evidence)
    }
  }

  getPtyOutputSequence(ptyId: string): number {
    return this.outputSequences.of(ptyId)
  }

  subscribeToTerminalData(
    ptyId: string,
    listener: (data: string, meta?: RuntimeTerminalDataMeta) => void
  ): () => void {
    return this.terminalStreamConsumers.subscribe(ptyId, listener)
  }

  holdFirstAttachOutput(ptyId: string) {
    const pty = this.deps.records.ptysById.get(ptyId)
    if (this.outputSequences.has(ptyId) || (pty && !restoredTerminalTailSeedAllowed(pty))) {
      return undefined
    }
    const held = this.retainPublishedTerminalOutput(ptyId)
    this.firstAttaches.set(ptyId, (this.firstAttaches.get(ptyId) ?? 0) + 1)
    const release = () => {
      held.release()
      const others = (this.firstAttaches.get(ptyId) ?? 1) - 1
      if (others > 0) {
        this.firstAttaches.set(ptyId, others)
      } else {
        this.firstAttaches.delete(ptyId)
      }
    }
    return { ring: held.ring, release }
  }

  /** Saved text may still be put in front of the lines received so far. */
  awaitsSavedText(ptyId: string): boolean {
    return (
      !this.outputSequences.reconciled().has(ptyId) &&
      (this.firstAttaches.has(ptyId) || this.deps.ptyHost.isKnownUnattachedLocalDaemonPty(ptyId))
    )
  }

  /** Keeps this PTY's published output from now on, so a phone stream can later resume from it. */
  retainPublishedTerminalOutput(ptyId: string): ReturnType<TerminalPublishedOutputRings['retain']> {
    return this.publishedOutputRings.retain(ptyId, {
      seq: this.getPtyOutputSequence(ptyId),
      size: () => this.deps.ptyHost.getTerminalSize(ptyId),
      subscribe: (listener) => this.subscribeToTerminalData(ptyId, listener)
    })
  }

  resetPublishedCoverage(ptyId: string): void {
    this.publishedOutputRings.get(ptyId)?.resetCoverage(this.getPtyOutputSequence(ptyId))
  }

  readRecentTerminalOutput(ptyId: string): string | undefined {
    return this.recentPtyOutputs.read(ptyId)
  }

  readPtyLastOutput(ptyId: string | null | undefined): string | undefined {
    return terminalLastOutput(ptyId ? this.deps.records.ptysById.get(ptyId) : undefined)
  }

  readExitedLaunchOutput(ptyId: string, incarnationId: string): string | undefined {
    const saved = this.deps.records.ptysById.get(ptyId)?.lastExitOutput
    return saved?.incarnationId === incarnationId ? saved.text : undefined
  }

  /** For quit: lets the next run read each agent's retained frame as the paint this run saw. */
  saveReattachedPaintLedger(): Promise<void> {
    const entries = new Map(
      [...this.deps.records.ptysById].flatMap(([ptyId, pty]) => {
        const entry = reattachedPaintEntry(pty, this.outputSequences.inProviderNumbering(ptyId))
        return entry ? [[ptyId, entry] as const] : []
      })
    )
    // A terminal this run never attached keeps the entry its last quit saved.
    return reattachedPaintLedger().save(entries, new Set(this.outputSequences.reconciled()))
  }

  async isRetainedFrameProven(ptyId: string, agent: string): Promise<boolean> {
    const entry = await reattachedPaintLedger().read(ptyId)
    return retainedFrameIsProven(entry, {
      incarnationId: this.deps.records.ptysById.get(ptyId)?.incarnationId ?? null,
      reattachedSequence: this.outputSequences.reattachedAt(ptyId),
      agent
    })
  }
}
