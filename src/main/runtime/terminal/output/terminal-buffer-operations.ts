import type {
  RuntimeVisibleTerminalState,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { OrcaRuntimeWithNotifyRemoteTerminalViewPresenceChanged } from '../layout/terminal-view-presence'
import type { HeadlessTerminalBuffer } from './headless-terminal-snapshots'
import { PaintedTerminalReads } from './painted-terminal-reads'
import type { ProviderTerminalBuffers } from './provider-terminal-buffers'
import { TerminalBufferSelection } from './terminal-buffer-selection'
import {
  applyRestoredTerminalTailSeedToTargets,
  buildRestoredTerminalTailSeed
} from './tail/terminal-tail-restore-seed'
import { HeadlessTerminalRetention } from './headless-terminal-retention'
import { HeadlessTerminalModels } from './headless-terminal-models'
import { HeadlessTerminalReplacement } from './headless-terminal-replacement'
import { HeadlessTerminalSeeds } from './headless-terminal-seeds'
import { HeadlessTerminalSnapshots } from './headless-terminal-snapshots'
import { HeadlessTerminalLiveOutput } from './headless-terminal-live-output'
import { ReattachedAgentStatus } from './reattached-agent-status'
import { SeededTerminalTitles } from './seeded-terminal-titles'
import { TrustDialogStatusObserver } from './trust-dialog-status-observer'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground'
import type { TerminalColorState } from '#shared/terminal/protocol/queries/terminal-view-attributes'
import { shouldForwardHeadlessTerminalQueryReply } from './headless-terminal-query-reply-policy'
import { shouldModelAnswerHiddenPtyQueries } from './terminal-model-query-authority'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'

export abstract class OrcaRuntimeWithSerializeMainTerminalBuffer extends OrcaRuntimeWithNotifyRemoteTerminalViewPresenceChanged {
  /** `ref` is the terminal whose title changed or the pane key whose start facts did. */
  protected abstract markPaneLiveTitlesDirty(ref: string): void
  protected abstract settleLostAgentSession(ptyId: string): void
  abstract readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent
  ): Promise<LaunchedAgentForeground>

  protected readonly headlessRetention = new HeadlessTerminalRetention(
    this.headlessTerminals,
    this.headlessHydrationState,
    (ptyId) => this.ptysById.get(ptyId)?.connected === true
  )

  protected readonly headlessModels = new HeadlessTerminalModels(
    {
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getWslDistro: (ptyId) => this.wslDistroByPtyId.get(ptyId),
      getController: () => this.ptyController,
      getScrollbackRows: () => this.headlessTerminalScrollbackRows,
      getSize: (ptyId) => this.getTerminalSize(ptyId),
      getLifecycleGeneration: (ptyId) => this.getPtyLifecycleGeneration(ptyId),
      isCurrentGeneration: (ptyId, generation) => this.isCurrentGeneration(ptyId, generation),
      forwardsQueryReply: (ptyId, reply) => this.shouldForwardTerminalQueryReply(ptyId, reply),
      scanProviderModes: (ptyId, data) => this.scanProviderModeTrackers(ptyId, data)
    },
    this.headlessTerminals
  )

  protected readonly headlessReplacement = new HeadlessTerminalReplacement(
    this.headlessModels,
    this.headlessRetention,
    this.providerSnapshotPreferredPtys,
    this.providerBuffers,
    this.terminalCwds,
    (ptyId) => this.getPtyLifecycleGeneration(ptyId)
  )

  private readonly seededTitles = new SeededTerminalTitles({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getLeaves: (ptyId) => this.getLeavesForPty(ptyId),
    getOrCreateTracker: (ptyId) => this.getOrCreatePtyTitleTrackerEntry(ptyId).tracker,
    nextObservation: () => this.nextTitleObservationSequence(),
    setManagementTitle: (pty, title, observedAt) =>
      this.setPtyManagementTitleFromObservedTitle(pty, title, observedAt),
    onChanged: (ptyId) => this.markPaneLiveTitlesDirty(ptyId)
  })

  private readonly headlessSeeds = new HeadlessTerminalSeeds(
    {
      hydration: this.headlessHydrationState,
      providerPreferred: this.providerSnapshotPreferredPtys,
      getController: () => this.ptyController,
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      recordOutput: (ptyId, data) => {
        this.terminalCwds.recordOutput(ptyId, data)
        this.recentPtyOutputs.append(ptyId, data)
      },
      getTrackedTitle: (ptyId) => this.terminalTitles.raw(ptyId),
      applySeededTitle: (ptyId, title) => this.seededTitles.apply(ptyId, title)
    },
    this.headlessModels,
    this.headlessRetention
  )

  private readonly headlessSnapshots = new HeadlessTerminalSnapshots(
    this.headlessTerminals,
    this.headlessRetention,
    this.terminalTitles,
    this.terminalCwds
  )

  protected readonly trustDialogStatus = new TrustDialogStatusObserver({
    getPaneAgent: (ptyId) => this.getPaneAgentForTuiIdle(ptyId),
    refreshForegroundAgent: (ptyId) => this.ptyForegroundAgent.refresh(ptyId),
    readLaunchedAgentForeground: (ptyId, agent) => this.readLaunchedAgentForeground(ptyId, agent),
    getEmulator: (ptyId) =>
      this.ptysById.has(ptyId) ? this.headlessTerminals.get(ptyId)?.emulator : undefined,
    readStatus: (ptyId) => {
      const pty = this.ptysById.get(ptyId)
      return pty ? this.readPtyAgentStatusRow(ptyId, pty) : undefined
    },
    publish: (ptyId, payload) =>
      this.agentStatusPublisher.publish(
        ptyId,
        { cleanData: '', payloads: [payload], lastPayloadCleanOffset: null },
        undefined,
        false
      )
  })

  protected readonly headlessLiveOutput = new HeadlessTerminalLiveOutput(
    {
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getSpawnCommand: (ptyId) => this.terminalSpawnCommandsByPtyId.get(ptyId),
      readStatusRow: (ptyId, pty) => this.readPtyAgentStatusRow(ptyId, pty),
      settleLostAgentSession: (ptyId) => this.settleLostAgentSession(ptyId),
      publishStatus: (ptyId, chunk) => this.agentStatusPublisher.publish(ptyId, chunk)
    },
    this.headlessModels,
    this.trustDialogStatus
  )

  protected readonly reattachedAgentStatus = new ReattachedAgentStatus(
    {
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getModel: (ptyId) => this.headlessTerminals.get(ptyId),
      getLifecycleGeneration: (ptyId) => this.getPtyLifecycleGeneration(ptyId),
      collectPaneKeys: (ptyId) => this.collectAgentStatusPaneKeysForPty(ptyId),
      identifyForeground: (ptyId) => this.ptyForegroundAgent.identifyForeground(ptyId),
      isRetainedFrameProven: (ptyId, agent) => this.isRetainedFrameProven(ptyId, agent),
      requestRepaint: (ptyId) => this.ptyController?.requestRepaint?.(ptyId),
      applyStatus: (ptyId, title, status) =>
        this.applyTrackedPtyTitle(ptyId, title, title, undefined, { statusOnly: true, status })
    },
    this.terminalScreens
  )

  protected readonly bufferSelection = new TerminalBufferSelection(
    {
      getController: () => this.ptyController,
      prefersProvider: (ptyId) => this.providerSnapshotPreferredPtys.has(ptyId),
      providerOwnsScrollback: (ptyId) =>
        this.headlessTerminals.get(ptyId)?.providerOwnsScrollback === true,
      serializeHeadless: (ptyId, opts) => this.headlessSnapshots.serialize(ptyId, opts),
      getCwd: (ptyId) => this.terminalCwds.cwdOf(ptyId),
      preferTrackedLastTitle: (ptyId, snapshot) =>
        this.terminalTitles.preferForSnapshot(ptyId, snapshot)
    },
    this.providerBuffers
  )

  serializeRendererTerminalBuffer(
    ...args: Parameters<TerminalBufferSelection['serializeRenderer']>
  ): ReturnType<TerminalBufferSelection['serializeRenderer']> {
    return this.bufferSelection.serializeRenderer(...args)
  }

  protected readonly paintedReads = new PaintedTerminalReads(
    {
      getModel: (ptyId) => this.headlessTerminals.get(ptyId),
      getController: () => this.ptyController,
      getLifecycleGeneration: (ptyId) => this.getPtyLifecycleGeneration(ptyId),
      isCurrentGeneration: (ptyId, generation) => this.isCurrentGeneration(ptyId, generation),
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      getSize: (ptyId) => this.getTerminalSize(ptyId),
      isRecoveredWorker: (ptyId) => this.legacyWorkerRecovery.hasRecoveredPty(ptyId),
      isUnattachedLocalDaemon: (ptyId) => this.isKnownUnattachedLocalDaemonPty(ptyId)
    },
    this.terminalScreens,
    this.providerBuffers
  )

  protected readCurrentTerminalWaitScreen(
    ptyId: string
  ): Promise<RuntimeVisibleTerminalState | null | undefined> {
    return this.terminalScreens.readForWait(ptyId)
  }

  protected captureAgentRestartHistorySeed(
    ptyId: string
  ): ReturnType<ProviderTerminalBuffers['captureRestartHistorySeed']> {
    return this.providerBuffers.captureRestartHistorySeed(ptyId)
  }

  serializeMainTerminalBuffer(
    ptyId: string,
    opts: { scrollbackRows?: number } = {}
  ): Promise<HeadlessTerminalBuffer | null> {
    return this.headlessSnapshots.serialize(ptyId, { ...opts, includeEmpty: true })
  }

  serializeHiddenOutputRecoveryBuffer(
    ...args: Parameters<TerminalBufferSelection['serializeHiddenOutputRecovery']>
  ): ReturnType<TerminalBufferSelection['serializeHiddenOutputRecovery']> {
    return this.bufferSelection.serializeHiddenOutputRecovery(...args)
  }

  getTerminalSize(ptyId: string): { cols: number; rows: number } | null {
    return this.ptyController?.getSize?.(ptyId) ?? null
  }

  isTerminalAlternateScreen(ptyId: string): boolean {
    return this.terminalScreens.isAlternate(ptyId)
  }

  // Restore RPC bytes bypass onPtyData; seed read/list state without waiters, orchestration events or fresh-output clocks.
  seedTerminalRestoreTail(ptyId: string, restore: { text?: string; lastTitle?: string }): void {
    const seed = restore.text ? buildRestoredTerminalTailSeed(restore.text) : null
    if (seed) {
      const pty = this.getOrCreatePtyWorktreeRecord(ptyId)
      // Why: live bytes outrank the seed — only never-written records take it,
      // so a same-run remount reattach cannot re-apply history it already has.
      if (applyRestoredTerminalTailSeedToTargets(pty, this.getLeavesForPty(ptyId), seed)) {
        this.waitBlockedChecks.primeBaselineFromSeededTail(ptyId)
      }
    }
    if (restore.lastTitle) {
      // Why: mirror renderer hydration — a title main already tracked live outranks the payload's persisted one.
      this.seededTitles.apply(ptyId, this.terminalTitles.raw(ptyId) ?? restore.lastTitle)
      // Why: an adopting runtime may already have published this tab under its default title.
      this.touchMobileSessionSnapshotsForPty(ptyId)
    }
  }

  // Adopted daemon sessions need retained-history hydration after relaunch or the empty headless model hides history from mobile.
  seedHeadlessTerminal(...args: Parameters<HeadlessTerminalSeeds['seed']>): void {
    this.headlessSeeds.seed(...args)
  }

  maybeHydrateHeadlessFromRenderer(ptyId: string): Promise<boolean> | null {
    return this.headlessSeeds.hydrateFromRenderer(ptyId)
  }

  restoreReattachedAgentStatus(ptyId: string): void {
    this.reattachedAgentStatus.restore(ptyId)
  }

  readHeadlessTerminalColorState(
    ptyId: string,
    parsedThroughSeq: number
  ): TerminalColorState | undefined {
    return this.headlessSnapshots.readColorState(ptyId, parsedThroughSeq)
  }

  readPlaceholderImageCommands(ptyId: string, imageIds: ReadonlySet<number>): string[] {
    return this.headlessSnapshots.readPlaceholderImageCommands(ptyId, imageIds)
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

  // Public: desktop-initiated clears (ipc/pty.ts) must also drop this mobile
  // mirror or a resubscribing mobile client resurrects the cleared scrollback.
  clearHeadlessTerminalBuffer(ptyId: string): Promise<void> {
    return this.headlessModels.clear(ptyId)
  }

  resetHeadlessTerminalInputModes(ptyId: string): Promise<void> {
    return this.headlessModels.resetInputModes(ptyId)
  }

  /** Headless and phone replies share the per-agent reply policy desktop applies in its renderer. */
  shouldForwardTerminalQueryReply(ptyId: string, reply: string): boolean {
    return shouldForwardHeadlessTerminalQueryReply(
      this.ptysById.get(ptyId)?.launchAgent ?? this.getPaneAgentForTuiIdle(ptyId),
      reply
    )
  }

  /** Claims a startup-dialog card choice while the screen still reads as that card; a moved highlight, a new dialog or an earlier claim on this screen fails. */
  claimStartupDialogChoice(ptyId: string, prompt: string): boolean {
    const received = this.getPtyOutputSequence(ptyId)
    // A model behind received output could vouch for a screen Claude has already changed.
    return (
      this.headlessTerminals.get(ptyId)?.outputSequence === received &&
      this.trustDialogStatus.claimChoice(ptyId, prompt, received)
    )
  }

  /** Capture reply ownership synchronously at ingestion; never re-read it when the queued write runs. */
  protected shouldAnswerQueriesForLiveChunk(ptyId: string): boolean {
    return shouldModelAnswerHiddenPtyQueries({
      ptyId,
      settings: this.store?.getSettings(),
      hasRemoteViewSubscriber: this.hasRemoteTerminalViewSubscriber(ptyId)
    })
  }

  /** True when this PTY's queries go unanswered unless its single receiving remote view answers them. */
  isSoleRemoteTerminalQueryOwner(ptyId: string): boolean {
    return (
      this.terminalViewSubscribers.remoteAnsweringQueriesCount(ptyId) === 1 &&
      shouldModelAnswerHiddenPtyQueries({
        ptyId,
        settings: this.store?.getSettings(),
        hasRemoteViewSubscriber: false
      })
    )
  }

  answerYieldedTerminalQueries(ptyId: string, statelessQueryData: string): void {
    this.headlessLiveOutput.answerYieldedQueries(ptyId, statelessQueryData)
  }

  private readPtyAgentStatusRow(
    ptyId: string,
    pty: RuntimePtyWorktreeRecord
  ): AgentStatusIpcPayload | undefined {
    const paneKey =
      this.getLeavesForPty(ptyId).map((leaf) => this.makeRuntimePaneKey(leaf))[0] ??
      this.paneOfPty(pty).paneKey
    return paneKey ? this.getAgentStatusSnapshotForPaneFn?.(paneKey)[0] : undefined
  }
}
