import {
  readTerminalComposerTypedText,
  type TerminalCursorContext
} from '#shared/terminal/input/terminal-composer-draft'
import type { TerminalBufferKind } from '#shared/terminal/predictive-echo/contracts'
import type { TerminalColorState } from '#shared/terminal/protocol/queries/terminal-view-attributes'
import type {
  RuntimeHeadlessTerminal,
  RuntimeTerminalBufferSnapshot
} from '../records/runtime-terminal-state-records'
import { HeadlessTerminalRecovery } from '../view/headless-terminal-recovery'
import type { RendererTerminalSerializer } from '../view/renderer-terminal-serializer'
import { createHeadlessScreenModels } from './headless-screen-models'
import { createHeadlessScreenReads } from './headless-screen-reads'
import type { HeadlessScreens, HeadlessScreensDeps } from './headless-screens-contract'
import type { HeadlessTerminalLiveOutput } from './headless-terminal-live-output'
import type { HeadlessTerminalModels } from './headless-terminal-models'
import type { HeadlessTerminalReplacement } from './headless-terminal-replacement'
import type { HeadlessTerminalRetention } from './headless-terminal-retention'
import type { HeadlessTerminalSeeds } from './headless-terminal-seeds'
import type {
  HeadlessTerminalBuffer,
  HeadlessTerminalSnapshots
} from './headless-terminal-snapshots'
import type { PaintedTerminalReads } from './painted-terminal-reads'
import type { TerminalPublishedOutputRing } from './terminal-published-output-ring'
import { prepareLeafTailMirrorMatches } from './tail/terminal-tail-state'
import {
  providerSnapshotLead,
  type AttachProviderSequence
} from './provider-sequence-reconciliation'
import { AUTHORITATIVE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from './provider-snapshot-budget'
import type { ProviderTerminalBuffers } from './provider-terminal-buffers'
import {
  applyRestoredTerminalTailSeed,
  applyRestoredTerminalTailSeedToTargets,
  buildRestoredTerminalTailSeed,
  restoredTerminalTailSeedAllowed
} from './tail/terminal-tail-restore-seed'
import type { TerminalBufferSelection } from './terminal-buffer-selection'
import type { TerminalScreens } from './terminal-screens'
import type { TrustDialogStatusObserver } from './trust-dialog-status-observer'
import type { TrustedTerminalScreens } from './trusted-terminal-screens'

type SavedTerminalText = { snapshot?: string; pendingEscapeTailAnsi?: string }

export class HeadlessScreensPart implements HeadlessScreens {
  readonly headlessTerminals = new Map<string, RuntimeHeadlessTerminal>()
  readonly providerBuffers: ProviderTerminalBuffers
  readonly terminalScreens: TerminalScreens
  readonly headlessRetention: HeadlessTerminalRetention
  readonly headlessModels: HeadlessTerminalModels
  readonly headlessReplacement: HeadlessTerminalReplacement
  readonly trustDialogStatus: TrustDialogStatusObserver
  readonly headlessLiveOutput: HeadlessTerminalLiveOutput
  readonly paintedReads: PaintedTerminalReads
  readonly trustedScreens: TrustedTerminalScreens
  readonly rendererTerminalSerializer: RendererTerminalSerializer
  readonly headlessTerminalRecovery: HeadlessTerminalRecovery

  private readonly providerSnapshotPreferredPtys = new Set<string>()
  private readonly headlessHydrationState = new Map<string, 'pending' | 'done'>()
  private readonly headlessSeeds: HeadlessTerminalSeeds
  private readonly headlessSnapshots: HeadlessTerminalSnapshots
  private readonly bufferSelection: TerminalBufferSelection

  constructor(private readonly deps: HeadlessScreensDeps) {
    const state = {
      live: this.headlessTerminals,
      providerPreferred: this.providerSnapshotPreferredPtys,
      prefersProvider: (ptyId: string) => this.prefersProviderSnapshot(ptyId),
      hydration: this.headlessHydrationState
    }
    const models = createHeadlessScreenModels(deps, state)
    this.providerBuffers = models.providerBuffers
    this.terminalScreens = models.terminalScreens
    this.headlessRetention = models.headlessRetention
    this.headlessModels = models.headlessModels
    this.headlessReplacement = models.headlessReplacement
    this.headlessSeeds = models.headlessSeeds
    this.trustDialogStatus = models.trustDialogStatus
    this.headlessLiveOutput = models.headlessLiveOutput

    const reads = createHeadlessScreenReads(deps, state, models)
    this.headlessSnapshots = reads.headlessSnapshots
    this.bufferSelection = reads.bufferSelection
    this.paintedReads = reads.paintedReads
    this.trustedScreens = reads.trustedScreens
    this.rendererTerminalSerializer = reads.rendererTerminalSerializer

    this.headlessTerminalRecovery = new HeadlessTerminalRecovery({
      preferProviderSnapshot: (ptyId) => this.providerSnapshotPreferredPtys.add(ptyId),
      dispose: (ptyId) => this.headlessRetention.dispose(ptyId),
      seed: (ptyId, data, size, metadata) => this.seedHeadlessTerminal(ptyId, data, size, metadata),
      getTerminalSize: (ptyId) => deps.ptyHost.getTerminalSize(ptyId),
      resize: (ptyId, cols, rows) => this.headlessModels.resize(ptyId, cols, rows),
      track: (ptyId, data, seq) => this.headlessLiveOutput.track(ptyId, data, seq),
      markHydrated: (ptyId) => this.headlessHydrationState.set(ptyId, 'done')
    })
  }

  prefersProviderSnapshot(ptyId: string): boolean {
    return (
      this.providerSnapshotPreferredPtys.has(ptyId) ||
      this.headlessTerminals.get(ptyId)?.emulator.hasWriteGap === true
    )
  }

  forgetSnapshotPreference(ptyId: string): void {
    this.providerSnapshotPreferredPtys.delete(ptyId)
  }

  isHydrating(ptyId: string): boolean {
    return (
      this.headlessHydrationState.get(ptyId) === 'pending' ||
      (!this.headlessTerminals.has(ptyId) &&
        !!this.deps.ptyHost.mainDaemonAttachments.pending(ptyId))
    )
  }

  hasHeadlessTerminalState(ptyId: string): boolean {
    return this.headlessTerminals.has(ptyId)
  }

  isTerminalAlternateScreen(ptyId: string): boolean {
    return this.terminalScreens.isAlternate(ptyId)
  }

  forgetProviderVisibleState(ptyId: string): void {
    this.terminalScreens.forgetProviderFrame(ptyId)
    this.deps.agents().restoredAgentDialogs.forget(ptyId)
  }

  synchronizePtyOutputSequenceFromProvider(
    ptyId: string,
    providerSequence: AttachProviderSequence,
    runtimeSequenceAtSpawnStart?: number,
    saved?: SavedTerminalText,
    ring?: TerminalPublishedOutputRing
  ): number {
    const { output, pruning } = this.deps
    if (
      ring &&
      saved?.snapshot &&
      providerSequence.generation === 'continued' &&
      !output.outputSequences.reconciled().has(ptyId)
    ) {
      this.joinFirstAttachTail(
        ptyId,
        providerSequence,
        // An escape cut at the end of the snapshot continues in the output after it.
        saved.snapshot + (saved.pendingEscapeTailAnsi ?? ''),
        ring
      )
    }
    const synchronized = output.outputSequences.synchronize(
      ptyId,
      providerSequence,
      runtimeSequenceAtSpawnStart,
      (replaced) => pruning().replaceProviderProcess(ptyId, replaced)
    )
    if (!synchronized) {
      return output.getPtyOutputSequence(ptyId)
    }
    const headless = this.headlessTerminals.get(ptyId)
    const { connection } = providerSequence
    const sameStream = connection !== undefined && headless?.attachedConnection === connection
    if (synchronized.snapshotMayCoverMissingState && !sameStream) {
      // Why: bytes can cross the control and stream sockets around attach, so the model may be partial
      // until a full renderer or provider snapshot is available.
      this.providerSnapshotPreferredPtys.add(ptyId)
    } else if (providerSequence.generation === 'reset') {
      this.providerSnapshotPreferredPtys.delete(ptyId)
    }

    if (headless && !synchronized.wasReconciled && providerSequence.generation === 'continued') {
      // Why queued: daemon bytes can reach main just before spawn resolves, and those writes need the baseline too.
      headless.writeChain = headless.writeChain.then(() => {
        headless.outputSequence = synchronized.sequence
      })
    }
    return synchronized.sequence
  }

  private joinFirstAttachTail(
    ptyId: string,
    sequence: AttachProviderSequence,
    snapshot: string,
    ring: TerminalPublishedOutputRing
  ): void {
    const { records, output, registry, input } = this.deps
    const early = output.getPtyOutputSequence(ptyId)
    const lead = providerSnapshotLead(sequence)
    const pty = early || lead ? registry().ensurePtyRecord(ptyId) : null
    if (!pty) {
      return
    }
    const leaves = records.getLeavesForPty(ptyId)
    const mirrors = prepareLeafTailMirrorMatches(pty, leaves)
    const targets = [pty, ...leaves.filter((_, i) => mirrors[i])]
    // Still in the pre-attach numbering and grid. A later checkpoint may cover part of this stream.
    const point = ring.pointAt(lead)
    const suffix = early <= lead ? [] : point && ring.readAfter(point, early)
    if (!suffix) {
      for (const target of targets) {
        target.tailTruncated = true
      }
      return
    }
    const seed = buildRestoredTerminalTailSeed(
      snapshot + suffix.map((chunk) => chunk.data).join('')
    )
    if (!seed) {
      return
    }
    const checks = input().waitBlockedChecks
    checks.flushPending(ptyId)
    const livePendingAnsi = pty.tailPendingAnsi
    for (const target of targets) {
      applyRestoredTerminalTailSeed(target, seed, { claimOwner: target === pty })
      target.tailWaitState = undefined
    }
    // A connection already lost no longer sends what the saved text shows.
    if (lead > early && !output.outputSequences.lost(ptyId, sequence.connection)) {
      pty.tailSeed = {
        through: sequence.value + lead,
        connection: sequence.connection,
        livePendingAnsi
      }
    }
    checks.forget(ptyId)
    checks.primeBaselineFromSeededTail(ptyId)
  }

  resolveProviderSnapshotSequence(
    ptyId: string,
    providerSequence: AttachProviderSequence,
    runtimeSequenceAtSpawnStart?: number
  ): number | undefined {
    return this.deps.output.outputSequences.resolveSnapshot(
      ptyId,
      providerSequence,
      runtimeSequenceAtSpawnStart
    )
  }

  serializeTerminalBuffer(
    ptyId: string,
    opts: { scrollbackRows?: number } = {}
  ): Promise<RuntimeTerminalBufferSnapshot | null> {
    return this.bufferSelection.serialize(ptyId, opts)
  }

  async serializeAuthoritativeTerminalBuffer(
    ptyId: string,
    opts: { scrollbackRows?: number } = {}
  ): Promise<RuntimeTerminalBufferSnapshot | null> {
    const providerSnapshot = await this.providerBuffers.serialize(ptyId, opts, {
      timeoutMs: AUTHORITATIVE_TERMINAL_SNAPSHOT_TIMEOUT_MS,
      retireOnTimeout: true
    })
    if (providerSnapshot) {
      return providerSnapshot
    }
    return this.bufferSelection.serialize(ptyId, opts)
  }

  serializeRendererTerminalBuffer(
    ...args: Parameters<TerminalBufferSelection['serializeRenderer']>
  ): ReturnType<TerminalBufferSelection['serializeRenderer']> {
    return this.bufferSelection.serializeRenderer(...args)
  }

  serializeHiddenOutputRecoveryBuffer(
    ...args: Parameters<TerminalBufferSelection['serializeHiddenOutputRecovery']>
  ): ReturnType<TerminalBufferSelection['serializeHiddenOutputRecovery']> {
    return this.bufferSelection.serializeHiddenOutputRecovery(...args)
  }

  serializeMainTerminalBuffer(
    ptyId: string,
    opts: { scrollbackRows?: number } = {}
  ): Promise<HeadlessTerminalBuffer | null> {
    return this.headlessSnapshots.serialize(ptyId, { ...opts, includeEmpty: true })
  }

  captureAgentRestartHistorySeed(
    ptyId: string
  ): ReturnType<ProviderTerminalBuffers['captureRestartHistorySeed']> {
    return this.providerBuffers.captureRestartHistorySeed(ptyId)
  }

  /** Seeds what reads and lists show after a restore, without waking waiters, orchestration or output clocks. */
  seedTerminalRestoreTail(ptyId: string, restore: { text?: string; lastTitle?: string }): void {
    if (restore.text) {
      this.seedRestoredTail(ptyId, restore.text)
    }
    if (restore.lastTitle) {
      // A title main already tracked live outranks the saved one.
      const title = this.deps.records.terminalTitles.raw(ptyId) ?? restore.lastTitle
      this.deps.ingestion().seededTitles.apply(ptyId, title)
      // An adopting runtime may already have published this tab under its default title.
      this.deps.tabs().touchMobileSessionSnapshotsForPty(ptyId)
    }
  }

  private seedRestoredTail(ptyId: string, text: string): void {
    // Adoption can seed twice, with a new leaf joining in between.
    const existing = this.deps.records.ptysById.get(ptyId)
    if (
      existing &&
      !restoredTerminalTailSeedAllowed(existing) &&
      !this.deps.records.getLeavesForPty(ptyId).some(restoredTerminalTailSeedAllowed)
    ) {
      return
    }
    const seed = buildRestoredTerminalTailSeed(text)
    if (!seed) {
      return
    }
    const pty = this.deps.registry().ensurePtyRecord(ptyId)
    const leaves = this.deps.records.getLeavesForPty(ptyId)
    // Live bytes outrank the seed: a record that was ever written keeps what it has.
    if (applyRestoredTerminalTailSeedToTargets(pty, leaves, seed)) {
      this.deps.input().waitBlockedChecks.primeBaselineFromSeededTail(ptyId)
    }
  }

  /** An adopted daemon session's kept history; without it a phone would see an empty terminal. */
  seedHeadlessTerminal(...args: Parameters<HeadlessTerminalSeeds['seed']>): void {
    this.headlessSeeds.seed(...args)
  }

  maybeHydrateHeadlessFromRenderer(ptyId: string): Promise<boolean> | null {
    return this.headlessSeeds.hydrateFromRenderer(ptyId)
  }

  readHeadlessTerminalColorState(
    ptyId: string,
    parsedThroughSeq: number
  ): TerminalColorState | undefined {
    return this.headlessSnapshots.readColorState(ptyId, parsedThroughSeq)
  }

  readPlaceholderImageCommands(
    ptyId: string,
    imageIds: ReadonlySet<number>,
    screen: TerminalBufferKind
  ): string[] {
    return this.headlessSnapshots.readPlaceholderImageCommands(ptyId, imageIds, screen)
  }

  readCaughtUpCursor(ptyId: string, rows?: number): TerminalCursorContext | null {
    const state = this.terminalScreens.wholeModel(ptyId)
    return state && state.outputSequence === this.deps.output.getPtyOutputSequence(ptyId)
      ? state.emulator.getCursorLineContext(rows)
      : null
  }

  readCaughtUpComposerTypedText(ptyId: string): string | null {
    return readTerminalComposerTypedText(this.readCaughtUpCursor(ptyId))
  }

  holdHeadlessTerminalThroughExit(ptyId: string): () => void {
    return this.headlessRetention.holdThroughExit(ptyId)
  }

  resizeHeadlessTerminalToPtyGrid(ptyId: string, cols: number, rows: number): void {
    this.headlessModels.resizeToPtyGrid(ptyId, cols, rows)
  }

  reflowHeadlessTerminalToPtyGrid(ptyId: string, cols: number, rows: number): void {
    this.headlessModels.reflowToPtyGrid(ptyId, cols, rows)
  }

  /** The desktop's own clear calls this too, or a phone that resubscribes brings the scrollback back. */
  clearHeadlessTerminalBuffer(ptyId: string): Promise<void> {
    return this.headlessModels.clear(ptyId)
  }

  resetHeadlessTerminalInputModes(ptyId: string): Promise<void> {
    return this.headlessModels.resetInputModes(ptyId)
  }

  async clearTerminalBuffer(handle: string): Promise<{ handle: string; cleared: boolean }> {
    const leaf = this.deps.records.resolveLeafForHandle(handle)
    if (!leaf?.ptyId) {
      throw new Error('terminal_not_found')
    }
    // Every copy of the history goes before a phone can take a snapshot of it.
    await this.deps.ptyHost.ptyController?.clearBuffer?.(leaf.ptyId)
    await this.clearHeadlessTerminalBuffer(leaf.ptyId)
    // A phone must not resume onto the scrollback it showed before the clear.
    this.deps.output.resetPublishedCoverage(leaf.ptyId)
    return { handle, cleared: true }
  }

  async resetTerminalInputModes(handle: string): Promise<{ handle: string; reset: boolean }> {
    const leaf = this.deps.records.resolveLeafForHandle(handle)
    if (!leaf?.ptyId) {
      throw new Error('terminal_not_found')
    }
    await this.deps.ptyHost.ptyController?.resetInputModes?.(leaf.ptyId)
    await this.resetHeadlessTerminalInputModes(leaf.ptyId)
    return { handle, reset: true }
  }
}
