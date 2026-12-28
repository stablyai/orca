import { OrcaRuntimeWithApplyTrackedPtyTitle } from './terminal-title-observation'
import type { RuntimeTerminalDataMeta } from './runtime-terminal-stream-consumers'
import { TerminalPublishedOutputRings } from './terminal-published-output-ring'
import {
  reattachedPaintEntry,
  reattachedPaintLedger,
  retainedFrameIsProven
} from '../wait/reattached-paint-ledger'
import { AgentPromptLifecycles } from '../input/agent-prompt-lifecycles'
import type { AttachProviderSequence } from './provider-sequence-reconciliation'
import type { TerminalBufferSelection } from './terminal-buffer-selection'
import type { RuntimeTerminalWriteOptions } from '../input/runtime-terminal-writer'
import type { WriteSettlement } from '#shared/terminal/pty/lifecycle/pty-write-settlement'
import type { RuntimeTerminalDriverState } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeTerminalAttention } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalBufferSnapshot } from '../records/runtime-terminal-state-records'
import { AUTHORITATIVE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from './provider-snapshot-budget'
import { assertTerminalInputWithinLimitWithYield } from '../input/terminal-send-payload'
import { getTerminalInputSequenceLedger } from '../../rpc/methods/terminal/terminal-input-sequence-ledger'
import { RemoteTerminalViewers } from '../view/remote-terminal-viewers'
import { EndpointReattachWait } from '../lifecycle/endpoint-reattach-wait'
import type { ReplacedProcessOutput } from './pty-output-sequences'

/** Where each terminal's output stands, who is watching it, and the buffers served from it. */
export abstract class RuntimeTerminalOutputStreams extends OrcaRuntimeWithApplyTrackedPtyTitle {
  protected abstract readonly bufferSelection: TerminalBufferSelection

  protected abstract writeTerminalInputChunks(
    ptyId: string,
    text: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined>

  protected readonly agentPromptLifecycles = new AgentPromptLifecycles({
    getTitleDisplayClear: (ptyId) => this.terminalTitles.displayClear(ptyId),
    classifyTitle: (ptyId, rawTitle) => this.classifyPtyTitleStatus(ptyId, rawTitle)
  })

  private readonly publishedOutputRings = new TerminalPublishedOutputRings()

  protected readonly endpointReattachWait = new EndpointReattachWait(
    this.mainDaemonAttachments,
    this.ptyGenerations
  )

  protected readonly remoteViewers = new RemoteTerminalViewers(
    {
      hasPty: (ptyId) => this.ptysById.has(ptyId),
      getController: () => this.ptyController,
      getPhones: () => this.terminalSizes.phones,
      isPhoneInputDraining: (ptyId, clientId) =>
        getTerminalInputSequenceLedger(this).isClosing(ptyId, clientId),
      readLastAttentionInputAt: (ptyId) => this.terminalRunFacts.readLastAttentionInputAt(ptyId)
    },
    this.terminalViewSubscribers,
    this.terminalDrivers,
    this.ptyGenerations
  )

  getPtyOutputSequence(ptyId: string): number {
    return this.outputSequences.of(ptyId)
  }

  protected advancePtyLifecycleGeneration(ptyId: string): void {
    this.ptyGenerations.advance(ptyId)
    this.providerBuffers.dropModeScan(ptyId)
    this.ptyGenerations.abortEnded(ptyId)
    this.agentPromptCorrelation.clearForPty(ptyId)
    // A stop intent belongs to one process incarnation; never let it label a
    // replacement process when the provider reports a generation reset.
    this.stopRequestedPtyIds.delete(ptyId)
    this.agentPromptLifecycles.startGeneration(ptyId)
    this.legacyWorkerRecovery.deleteRecoveredPty(ptyId)
    // Why: a respawn under the same session id needs its own main attach.
    this.mainDaemonAttachments.forget(ptyId)
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      pty.outputObservedSince = null
      // Foreground reads judged the previous process.
      pty.screenIdleRefusals = 0
      pty.screenIdleUnnamed = false
    }
    // Why: a provider response belongs to the process generation that issued
    // it; a respawn must neither reuse its frame nor join its in-flight call.
    this.providerBuffers.dropAcquisitions(ptyId)
    this.forgetProviderVisibleState(ptyId)
    // A phone that saw the previous process gets a fresh snapshot, never a resume across the respawn.
    this.resetPublishedTerminalOutputCoverage(ptyId)
  }

  /** Ends resume onto output published so far: the phone's next subscribe gets a snapshot. */
  protected resetPublishedTerminalOutputCoverage(ptyId: string): void {
    this.publishedOutputRings.get(ptyId)?.resetCoverage(this.getPtyOutputSequence(ptyId))
  }

  /** For quit: lets the next run read each agent's retained frame as the paint this run saw. */
  saveReattachedPaintLedger(): Promise<void> {
    const entries = new Map(
      [...this.ptysById].flatMap(([ptyId, pty]) => {
        const entry = reattachedPaintEntry(pty, this.outputSequences.inProviderNumbering(ptyId))
        return entry ? [[ptyId, entry] as const] : []
      })
    )
    // A terminal this run never attached keeps the entry its last quit saved.
    return reattachedPaintLedger().save(entries, new Set(this.outputSequences.reconciled()))
  }

  /** Whether the quit ledger proves the reattached frame is this agent's own last paint. */
  protected async isRetainedFrameProven(ptyId: string, agent: string): Promise<boolean> {
    const entry = await reattachedPaintLedger().read(ptyId)
    return retainedFrameIsProven(entry, {
      incarnationId: this.ptysById.get(ptyId)?.incarnationId ?? null,
      reattachedSequence: this.outputSequences.reattachedAt(ptyId),
      agent
    })
  }

  synchronizePtyOutputSequenceFromProvider(
    ptyId: string,
    providerSequence: { value: number; generation: 'continued' | 'reset'; connection?: number },
    runtimeSequenceAtSpawnStart?: number
  ): number {
    const synchronized = this.outputSequences.synchronize(
      ptyId,
      providerSequence,
      runtimeSequenceAtSpawnStart,
      (replaced) => this.replaceProviderProcess(ptyId, replaced)
    )
    if (!synchronized) {
      return this.getPtyOutputSequence(ptyId)
    }
    if (synchronized.snapshotMayCoverMissingState) {
      // Why: bytes can cross the control/stream sockets around attach. Until a
      // full renderer/provider snapshot is available, a partial model is unsafe.
      this.providerSnapshotPreferredPtys.add(ptyId)
    } else if (providerSequence.generation === 'reset') {
      this.providerSnapshotPreferredPtys.delete(ptyId)
    }

    const headless = this.headlessTerminals.get(ptyId)
    if (headless && !synchronized.wasReconciled && providerSequence.generation === 'continued') {
      // Why: daemon bytes can reach main just before spawn resolves. Queue the
      // baseline behind those writes so their emulator sequence is rebased too.
      headless.writeChain = headless.writeChain.then(() => {
        headless.outputSequence = synchronized.sequence
      })
    }
    return synchronized.sequence
  }

  /** The provider started a new process under this PTY's id. */
  private replaceProviderProcess(
    ptyId: string,
    { replacesExisting, postSpawnSequence }: ReplacedProcessOutput
  ): void {
    this.advancePtyLifecycleGeneration(ptyId)
    // Why: daemon respawn/cold restore starts a new absolute domain. Old
    // emulator state cannot remain authoritative over the replacement.
    if (replacesExisting) {
      this.headlessRetention.dispose(ptyId)
    }
    this.providerModeTrackersByPtyId.delete(ptyId)
    this.wslDistroByPtyId.delete(ptyId)
    this.terminalCwds.forgetReported(ptyId)
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      this.terminalIdentity.setPtyWslDistro(pty, null)
    }
    if (replacesExisting && postSpawnSequence === 0) {
      // The replaced process's live facet says nothing about its successor.
      this.agentStatusPublisher.clearLiveFacet(ptyId)
      this.resetTrackedTerminalStateForProviderGeneration(ptyId)
    }
  }

  resolveProviderSnapshotSequence(
    ptyId: string,
    providerSequence: AttachProviderSequence,
    runtimeSequenceAtSpawnStart?: number
  ): number | undefined {
    return this.outputSequences.resolveSnapshot(
      ptyId,
      providerSequence,
      runtimeSequenceAtSpawnStart
    )
  }

  /** The local provider lost this PTY's endpoint; main re-attaches it so its output and input resume. */
  notePtyEndpointLoss(ptyId: string, lostConnection?: number): void {
    // A live connection that refused input dropped no stream, so nothing was detached.
    if (lostConnection !== undefined) {
      this.outputSequences.noteEndpointLoss(ptyId, lostConnection)
    }
    this.mainDaemonAttachments.noteEndpointLoss(ptyId)
  }

  subscribeToTerminalData(
    ptyId: string,
    listener: (data: string, meta?: RuntimeTerminalDataMeta) => void
  ): () => void {
    return this.terminalStreamConsumers.subscribe(ptyId, listener)
  }

  /** Keeps this PTY's published output from now on, so a phone stream can later resume from it. */
  retainPublishedTerminalOutput(ptyId: string): ReturnType<TerminalPublishedOutputRings['retain']> {
    return this.publishedOutputRings.retain(ptyId, {
      seq: this.getPtyOutputSequence(ptyId),
      size: () => this.getTerminalSize(ptyId),
      subscribe: (listener) => this.subscribeToTerminalData(ptyId, listener)
    })
  }

  readRecentTerminalOutput(ptyId: string): string | undefined {
    return this.recentPtyOutputs.read(ptyId)
  }

  readExitedLaunchOutput(ptyId: string, incarnationId: string): string | undefined {
    const saved = this.ptysById.get(ptyId)?.lastExitOutput
    return saved?.incarnationId === incarnationId ? saved.text : undefined
  }

  protected notifyRemoteTerminalViewPresenceChanged(ptyId: string): void {
    try {
      this.onRemoteTerminalViewPresenceChanged?.(ptyId)
    } catch (err) {
      console.error('[runtime] remote view presence listener threw', { ptyId, err })
    }
  }

  registerRemoteTerminalViewSubscriber(
    ...args: Parameters<RemoteTerminalViewers['register']>
  ): () => void {
    return this.remoteViewers.register(...args)
  }

  getTerminalAttention(ptyId: string): RuntimeTerminalAttention {
    return this.remoteViewers.attention(ptyId)
  }

  isMobileTerminalQueryReplyAuthority(ptyId: string, clientId: string): boolean {
    return this.remoteViewers.isPhoneReplyAuthority(ptyId, clientId)
  }

  /** Live local daemon sessions with no ingested bytes need attachment; existing headless state or snapshot reconciliation means attach already began. */
  protected isKnownUnattachedLocalDaemonPty(ptyId: string): boolean {
    return this.mainDaemonAttachments.isKnownUnattachedLocal(ptyId)
  }

  /** Mark a raw-output viewer without transferring terminal query authority. */
  registerRawTerminalViewSubscriber(ptyId: string): () => void {
    return this.terminalViewSubscribers.registerRaw(ptyId)
  }

  /** Raw stream presence prevents provider thinning without changing reply ownership. */
  hasRawTerminalViewSubscriber(ptyId: string): boolean {
    return this.terminalViewSubscribers.hasRaw(ptyId)
  }

  /** A pane or remote view uses this PTY; main's own ingestion stream does not count. */
  hasTerminalViewer(ptyId: string): boolean {
    return this.getLeavesForPty(ptyId).length > 0 || this.hasRawTerminalViewSubscriber(ptyId)
  }

  /** Whether a remote view answers this PTY's queries now. */
  hasRemoteTerminalViewSubscriber(ptyId: string): boolean {
    return this.terminalViewSubscribers.hasRemoteAnsweringQueries(ptyId)
  }

  subscribeToDriverChanges(
    ptyId: string,
    listener: (driver: RuntimeTerminalDriverState) => void
  ): () => void {
    return this.terminalDrivers.subscribe(ptyId, listener)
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

  /** Raw keystroke pass-through for the pop-out dashboard's terminal preview.
   *  Honors the mobile-presence lock like the main window's pty:write path. */
  async writeTerminalPreviewInput(ptyId: string, data: string): Promise<boolean> {
    if (data.length === 0) {
      return false
    }
    try {
      await assertTerminalInputWithinLimitWithYield(data)
      await this.writeTerminalInputChunks(ptyId, data, {
        inputKind: 'driving',
        inputSource: 'desktop'
      })
      return true
    } catch {
      return false
    }
  }

  hasHeadlessTerminalState(ptyId: string): boolean {
    return this.headlessTerminals.has(ptyId)
  }
}
