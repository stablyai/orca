import type {
  RuntimePtyWorktreeRecord,
  RuntimePtyTitleTrackerEntry
} from '../records/runtime-terminal-state-records'
import { normalizeTerminalTitle } from '#shared/agent-status/title/agent-title-status'
import type { TerminalPaneAttribution } from './terminal-pane-attribution'
import type {
  TerminalSideEffectBatch,
  TerminalSideEffectFact
} from '#shared/terminal/output/terminal-side-effect-facts'
import { isCursorNativeAgentTitle } from '#shared/agent-status/title/agent-title-core'
import type { RuntimeClientEventBus } from '../../client/events/runtime-client-event-bus'

export type TerminalSideEffectsHost = {
  trackers(): ReadonlyMap<string, RuntimePtyTitleTrackerEntry>
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getOutputSequence(ptyId: string): number
  paneOf(ptyId: string): ReturnType<TerminalPaneAttribution['sideEffectPane']>
  isOwnerPtyId(ptyId: string): boolean
  /** The window's own feed; null when this process has none. */
  getLocalListener(): ((batch: TerminalSideEffectBatch) => void) | null
  /** The agent exited or its command finished, whether or not anyone consumes the fact. */
  onAgentGone(ptyId: string): void
  countClientListeners(): number
  emitClientEvent: RuntimeClientEventBus['emit']
}

/** Tells the window and paired clients what a terminal's bytes meant: titles, bells, finished commands, agent turns. */
export class TerminalSideEffects {
  private localConsumerAvailable = false
  private consumerAvailable = false
  // A backend-owned desktop retains a headless graph even with live document ports.
  private desktopConsumer?: boolean

  constructor(private readonly host: TerminalSideEffectsHost) {}

  get hasConsumer(): boolean {
    return this.consumerAvailable
  }

  setDesktopConsumerAvailable(available: boolean): void {
    this.desktopConsumer = available
    this.setConsumerAvailable(available)
  }

  setConsumerAvailable(available: boolean): void {
    this.localConsumerAvailable =
      (this.desktopConsumer ?? available) && this.host.getLocalListener() !== null
    this.refreshConsumerAvailability()
  }

  refreshConsumerAvailability(): void {
    const nextAvailable = this.localConsumerAvailable || this.host.countClientListeners() > 0
    if (nextAvailable === this.consumerAvailable) {
      return
    }
    this.consumerAvailable = nextAvailable
    for (const entry of this.host.trackers().values()) {
      entry.tracker.setTransientSideEffectScanningEnabled(nextAvailable)
    }
  }

  /** Record one derived side-effect fact: batched per chunk while applying
   *  bytes, emitted immediately for between-chunk facts (stale-title timer). */
  record(ptyId: string, fact: TerminalSideEffectFact): void {
    if (fact.kind === 'agent-exited' || fact.kind === 'command-finished') {
      this.host.onAgentGone(ptyId)
    }
    const entry = this.host.trackers().get(ptyId)
    if (entry) {
      trackMode2031(entry, fact)
    }
    if (!this.consumerAvailable) {
      return
    }
    if (entry?.applyingChunk) {
      entry.pendingFacts.push(fact)
      return
    }
    this.emitBatch(ptyId, [fact])
  }

  /** A later prompt can subscribe for the shell itself before the mark settles; that one stays. */
  noteFinishMark(ptyId: string): void {
    const entry = this.host.trackers().get(ptyId)
    if (entry?.mode2031) {
      entry.mode2031 = 'ending'
    }
  }

  isMode2031Subscribed(ptyId: string): boolean {
    return Boolean(this.host.trackers().get(ptyId)?.mode2031)
  }

  private emitBatch(ptyId: string, facts: TerminalSideEffectFact[]): void {
    if (!this.consumerAvailable || facts.length === 0) {
      return
    }
    const batch: TerminalSideEffectBatch = {
      ptyId,
      seq: this.host.getOutputSequence(ptyId),
      facts,
      ...this.host.paneOf(ptyId)
    }
    // The window's own feed carries no teammate's own terminal.
    if (this.localConsumerAvailable && this.host.isOwnerPtyId(ptyId)) {
      try {
        this.host.getLocalListener()?.(batch)
      } catch (err) {
        console.error('[runtime] terminal side-effect listener threw', { ptyId, err })
      }
    }
    if (this.host.countClientListeners() > 0) {
      this.host.emitClientEvent({ type: 'terminalSideEffects', batch })
    }
  }

  /** Emit the facts batched while applying one chunk/frame as a single
   *  pty:sideEffect batch, preserving byte order. */
  flushPending(ptyId: string, entry: RuntimePtyTitleTrackerEntry): void {
    if (entry.pendingFacts.length > 0) {
      const facts = entry.pendingFacts
      entry.pendingFacts = []
      this.emitBatch(ptyId, facts)
    }
    const afterFacts = entry.afterFacts
    entry.afterFacts = []
    for (const run of afterFacts) {
      run()
    }
  }

  /** Runs `run` after the chunk being applied has emitted its facts, or now between chunks. */
  runAfterPending(ptyId: string, run: () => void): void {
    const entry = this.host.trackers().get(ptyId)
    if (entry?.applyingChunk) {
      entry.afterFacts.push(run)
      return
    }
    run()
  }

  /** Replay batch for renderer (re)attach — the no-attention-replay rule: snapshots
   *  restore title and mode-2031 state, never historical bells/completions. */
  titleSnapshot(ptyId: string): TerminalSideEffectBatch | null {
    const tracker = this.host.trackers().get(ptyId)?.tracker
    const recordTitle = this.host.getPty(ptyId)?.lastOscTitle
    const normalizedTitle = tracker?.getLastNormalizedTitle() ?? null
    // Why: a record-fallback snapshot must not replay the bare cursor-agent literal over a
    // tracker title Orca synthesized from hooks — but with no tracker title it is the pane's
    // only Cursor identity, so restored/mobile tabs keep it (#10258).
    const rawTitle =
      recordTitle && (normalizedTitle === null || !isCursorNativeAgentTitle(recordTitle))
        ? recordTitle
        : null
    const facts: TerminalSideEffectFact[] = []
    if (normalizedTitle !== null || rawTitle) {
      facts.push({
        kind: 'title',
        normalizedTitle: normalizedTitle ?? normalizeTerminalTitle(rawTitle!),
        rawTitle: rawTitle ?? normalizedTitle!
      })
    }
    if (this.isMode2031Subscribed(ptyId)) {
      facts.push({ kind: '2031-subscribe' })
    }
    if (facts.length === 0) {
      return null
    }
    return {
      ptyId,
      seq: this.host.getOutputSequence(ptyId),
      replay: true,
      facts,
      ...this.host.paneOf(ptyId)
    }
  }
}

function trackMode2031(entry: RuntimePtyTitleTrackerEntry, fact: TerminalSideEffectFact): void {
  if (fact.kind === '2031-subscribe') {
    entry.mode2031 = 'subscribed'
  } else if (
    fact.kind === '2031-unsubscribe' ||
    (fact.kind === 'command-finished' && entry.mode2031 === 'ending')
  ) {
    entry.mode2031 = null
  }
}
