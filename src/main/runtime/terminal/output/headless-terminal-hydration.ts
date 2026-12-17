import {
  onHeadlessReady,
  PendingHeadlessTerminal,
  retainedChunkBytes
} from './headless-emulator-gate'
import type {
  RuntimeHeadlessTerminal,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { splitFreebuffScreenUpdates } from '../../../../shared/agent-status/output/freebuff-screen-status'
import { HeadlessRendererSeed } from './headless-renderer-seed'
import { observeFreebuffTerminalStatus } from './freebuff-terminal-status'
import type { PreScannedHeadlessTerminalChunk } from './pty-chunk-osc-title-prescan'
import {
  observeCodexCapacityTerminalStatus,
  observeCodexReconnectFailure
} from './codex-notice-terminal-status'
import { TrustDialogStatusObserver } from './trust-dialog-status-observer'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  detectAgentStatusFromTitle,
  normalizeTerminalTitle
} from '../../../../shared/agent-status/title/agent-title-status'
import {
  scanTerminalReplyQuerySequences,
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
} from '../../../../shared/terminal/protocol/queries/terminal-reply-query-scan'
import { outputBeyondHeadlessSeed } from './headless-seed-coverage'

export abstract class OrcaRuntimeWithMaybeHydrateHeadlessFromRenderer extends HeadlessRendererSeed {
  /** `ref` is the terminal whose title changed or the pane key whose start facts did. */
  protected abstract markPaneLiveTitlesDirty(ref: string): void
  protected abstract settleLostAgentSession(ptyId: string): void
  abstract readLaunchedAgentForeground(
    ptyId: string,
    agent: TuiAgent
  ): Promise<LaunchedAgentForeground>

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
      this.emitTerminalAgentStatusEvents(
        ptyId,
        { cleanData: '', payloads: [payload], lastPayloadCleanOffset: null },
        undefined,
        false
      )
  })

  /** Claims a startup-dialog card choice while the screen still reads as that card; a moved highlight, a new dialog or an earlier claim on this screen fails. */
  claimStartupDialogChoice(ptyId: string, prompt: string): boolean {
    const received = this.getPtyOutputSequence(ptyId)
    // A model behind received output could vouch for a screen Claude has already changed.
    return (
      this.headlessTerminals.get(ptyId)?.outputSequence === received &&
      this.trustDialogStatus.claimChoice(ptyId, prompt, received)
    )
  }

  // Historical seeds update display status only, never live evidence, waiters or orchestration delivery.
  protected applySeededAgentStatus(ptyId: string, title: string): void {
    if (!title) {
      return
    }
    // Seed cold title trackers for completion/stale-working timers; observed live titles always win.
    this.getOrCreatePtyTitleTrackerEntry(ptyId).tracker.seedInitialTitle(title)
    const status = detectAgentStatusFromTitle(title)
    // Store normalized title evidence like live output; display clears still project over native working titles.
    const seededTitle = normalizeTerminalTitle(title)
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      const observedAt = this.nextTitleObservationSequence()
      pty.lastOscTitle = seededTitle
      pty.lastOscTitleAt = observedAt
      this.setPtyManagementTitleFromObservedTitle(pty, seededTitle, observedAt)
      // A restored working title's next idle ends that turn, not an agent starting at rest.
      if (status === 'working') {
        pty.lastAgentStatusEndedTurn = true
      }
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      // Seed even non-agent titles so worktree.ps can reclassify instead of treating the pane as agentless.
      leaf.lastOscTitle = seededTitle
      leaf.lastOscTitleAt = this.nextTitleObservationSequence()
      if (status !== null) {
        leaf.lastAgentStatus = status
      }
    }
    this.markPaneLiveTitlesDirty(ptyId)
  }

  protected trackHeadlessTerminalData(
    ptyId: string,
    data: string,
    outputSequence: number,
    forwardQueryReplies = false,
    preScanned?: PreScannedHeadlessTerminalChunk
  ): void {
    const model = this.getOrCreateHeadlessTerminal(ptyId)
    const outputObservedAt = Date.now()
    onHeadlessReady(
      model,
      (state) =>
        this.queueHeadlessWrite(
          state,
          ptyId,
          data,
          outputSequence,
          outputObservedAt,
          forwardQueryReplies,
          preScanned
        ),
      model instanceof PendingHeadlessTerminal ? retainedChunkBytes(data, preScanned) : 0
    )
  }

  private queueHeadlessWrite(
    state: RuntimeHeadlessTerminal,
    ptyId: string,
    data: string,
    outputSequence: number,
    outputObservedAt: number,
    forwardQueryReplies: boolean,
    preScanned?: PreScannedHeadlessTerminalChunk
  ): void {
    const completion = state.writeChain.then(async () => {
      // Capture reply ownership at ingestion, then scan inside the chain so live bytes and seeds retain total order.
      state.ownership.scan(data)
      if (state.seedCoverage) {
        const suffix = outputBeyondHeadlessSeed(state, data, outputSequence, preScanned)
        // A snapshot paints cells but cannot answer live queries main owned at ingestion.
        if (forwardQueryReplies && suffix !== 'unmappable') {
          const covered = suffix === 'covered' ? data.length : data.length - suffix.data.length
          if (covered > 0) {
            const prefix = (preScanned?.escapeTail?.before ?? '') + data.slice(0, covered)
            const { queries } = scanTerminalReplyQuerySequences(
              prefix,
              0,
              EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
            )
            if (queries.length) {
              await state.emulator.write(queries.map((query) => query.data).join(''), {
                forwardQueryReplies
              })
            }
          }
        }
        if (suffix === 'covered') {
          return
        }
        if (suffix === 'unmappable') {
          if (this.headlessTerminals.get(ptyId) === state) {
            this.providerSnapshotPreferredPtys.add(ptyId)
            this.headlessHydrationState.set(ptyId, 'incomplete')
          }
          return
        }
        if (suffix.data !== data) {
          data = suffix.data
          preScanned = undefined
        }
        if (suffix.escapeTail) {
          await state.emulator.write(suffix.escapeTail)
        }
      }
      const chunks = splitFreebuffScreenUpdates(data, state.emulator.partialEscapeTailAnsi)
      const isWholeChunk = chunks.length === 1 && chunks[0] === data
      const wholeWriteOpts = isWholeChunk
        ? {
            forwardQueryReplies,
            preScannedEscapeTail: preScanned?.escapeTail,
            preScannedOscTitle: preScanned?.oscTitle
          }
        : { forwardQueryReplies }
      for (const chunk of chunks) {
        await state.emulator.write(chunk, wholeWriteOpts)
        const pty = this.ptysById.get(ptyId)
        if (!pty || this.headlessTerminals.get(ptyId) !== state) {
          continue
        }
        const command = this.terminalSpawnCommandsByPtyId.get(ptyId)
        const readStatus = () => this.readPtyAgentStatusRow(ptyId, pty)
        // Remote hosts report status themselves, but only this runtime can settle its own dispatches.
        if (
          observeCodexReconnectFailure(state.emulator, chunk, command, pty.launchAgent, readStatus)
        ) {
          this.settleLostAgentSession(ptyId)
        }
        if (!pty.connectionId) {
          this.trustDialogStatus.observe(ptyId, state.emulator, chunk)
          const payload =
            observeCodexCapacityTerminalStatus(
              state.emulator,
              chunk,
              command,
              pty.launchAgent,
              readStatus,
              outputObservedAt
            ) ??
            observeFreebuffTerminalStatus(
              state.emulator,
              chunk,
              command,
              pty.launchAgent,
              isWholeChunk && preScanned?.oscTitle?.completeInChunk
                ? preScanned.oscTitle.title
                : undefined
            )
          if (payload) {
            pty.lastExplicitAgentStatus = {
              state: payload.state,
              updatedAt: Date.now(),
              sessionBoundary: payload.sessionBoundary
            }
            this.emitTerminalAgentStatusEvents(ptyId, {
              cleanData: '',
              payloads: [payload],
              lastPayloadCleanOffset: null
            })
          }
        }
      }
      state.outputSequence = outputSequence
    })
    state.writeChain = completion.catch(() => {})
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
