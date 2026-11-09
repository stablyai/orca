import type { ProcessedAgentStatusChunk } from '../../../../shared/agent-status/transport/agent-status-osc'
import type {
  RuntimePtyWorktreeRecord,
  RuntimeLeafRecord,
  RuntimePtyTitleTrackerEntry
} from '../records/runtime-terminal-state-records'
import type { RuntimeSyncedLeaf } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeWithPreparePtyExecutionContext } from '../launch/terminal-execution-context'
import { advertisedUrlWatcher } from '../../../ports/advertised-url-watcher'
import { appendNormalizedToTailBuffer } from './tail/terminal-tail-buffer'
import { normalizeTerminalChunk } from './terminal-ansi-normalization'
import { observeTerminalCommandPaint } from '../input/terminal-command-paint-record'
import type { CommandPaintMarks } from '../input/terminal-command-paint'
import {
  appendCompletedTerminalTranscript,
  detachSharedTailRings,
  ensureOwnedTailRings,
  prepareLeafTailMirrorMatches,
  readTerminalTailPreview
} from './tail/terminal-tail-state'
import {
  computeTerminalTailWaitState,
  tailGainedNewerBlockedReason
} from '../wait/terminal-wait-tail-state'
import {
  preScanPtyChunkOscTitles,
  type PreScannedHeadlessTerminalChunk
} from './pty-chunk-osc-title-prescan'
import { recordPtyExplicitAgentStatus } from './pty-explicit-agent-status'

export abstract class OrcaRuntimeWithOnPtyData extends OrcaRuntimeWithPreparePtyExecutionContext {
  protected abstract recordOsc7MetadataForPty(
    ptyId: string,
    data: string
  ): { cwd: string | null; cwdChanged: boolean }
  protected abstract processAgentStatusOscForPty(
    ptyId: string,
    data: string
  ): ProcessedAgentStatusChunk
  protected abstract recordRecentPtyOutput(ptyId: string, data: string): void
  protected abstract noteCommandPaintMarks(ptyId: string, marks: CommandPaintMarks): void
  protected abstract shouldAnswerQueriesForLiveChunk(ptyId: string): boolean
  abstract maybeHydrateHeadlessFromRenderer(ptyId: string): Promise<boolean> | null
  protected abstract trackHeadlessTerminalData(
    ptyId: string,
    data: string,
    outputSequence: number,
    forwardQueryReplies?: boolean,
    preScanned?: PreScannedHeadlessTerminalChunk
  ): void
  protected abstract getOrCreatePtyWorktreeRecord(ptyId: string): RuntimePtyWorktreeRecord | null
  protected abstract scheduleWaitBlockedCheck(ptyId: string, appendedText: string, at: number): void
  protected abstract getLeavesForPty(ptyId: string): readonly RuntimeLeafRecord[]
  protected abstract recordPtyWorktree(
    ptyId: string,
    worktreeId: string,
    state?: Partial<
      Pick<
        RuntimePtyWorktreeRecord,
        | 'connected'
        | 'lastOutputAt'
        | 'tabId'
        | 'paneKey'
        | 'surfaceRecordedAtGraphSequence'
        | 'title'
        | 'connectionId'
        | 'runtimeSessionOwned'
        | 'isWsl'
        | 'wslDistro'
        | 'incarnationId'
        | 'agentSessionOwners'
      > & { preview: string }
    >
  ): RuntimePtyWorktreeRecord
  protected abstract makeRuntimePaneKey(
    leaf: Pick<RuntimeSyncedLeaf, 'tabId' | 'leafId' | 'paneRuntimeId'>
  ): string
  protected abstract getOrCreatePtyTitleTrackerEntry(ptyId: string): RuntimePtyTitleTrackerEntry
  protected abstract emitBobApprovalWaiting(ptyId: string): void
  protected abstract emitTerminalAgentStatusEvents(
    ptyId: string,
    chunk: Pick<ProcessedAgentStatusChunk, 'payloads'> & Partial<ProcessedAgentStatusChunk>,
    provenance?: { origin: 'process'; yieldsToHookSince: number }
  ): void
  protected abstract restoreAgentPromptLifecycleByteOrder(
    ptyId: string,
    titleInput: string,
    lastPayloadTitleOffset: number | null
  ): void
  protected abstract flushPendingTerminalSideEffectFacts(
    ptyId: string,
    entry: RuntimePtyTitleTrackerEntry
  ): void

  /** Scan on arrival for the settled tracker and the shared in-flight capture tracker. */
  protected scanProviderModeTrackers(ptyId: string, data: string): void {
    this.providerModeTrackersByPtyId.get(ptyId)?.scan(data)
    this.providerModeSnapshotScansByPtyId.get(ptyId)?.tracker.scan(data)
  }

  onPtyData(
    ptyId: string,
    data: string,
    at: number,
    sequenceChars = data.length,
    transformed = false
  ): number {
    const outputSequence = (this.ptyOutputSequenceById.get(ptyId) ?? 0) + sequenceChars
    this.ptyOutputSequenceById.set(ptyId, outputSequence)
    this.scanProviderModeTrackers(ptyId, data)
    const osc7Metadata = this.recordOsc7MetadataForPty(ptyId, data)
    const cwd = osc7Metadata.cwd
    const cwdChanged = osc7Metadata.cwdChanged
    const agentStatusChunk = this.processAgentStatusOscForPty(ptyId, data)
    // Compute partial-escape tail and OSC titles once per chunk for headless emulation, Freebuff, title tracking, and renderer delivery.
    const escapeTail = this.advancePtyEscapeTailForChunk(ptyId, data)
    const cleanData = agentStatusChunk.cleanData
    const previousTitleScanTail = this.oscTitleScanTailByPtyId.get(ptyId)
    const oscScan = preScanPtyChunkOscTitles(data, cleanData, previousTitleScanTail)
    const { titleInput, titleEntries, cleanHasOscIntroducer } = oscScan
    if (oscScan.nextTitleScanTail.length > 0) {
      this.oscTitleScanTailByPtyId.set(ptyId, oscScan.nextTitleScanTail)
    } else {
      this.oscTitleScanTailByPtyId.delete(ptyId)
    }

    this.recordRecentPtyOutput(ptyId, data)
    // Use advertised dev-server URLs for workspace ports instead of kernel bind addresses.
    advertisedUrlWatcher.ingest(ptyId, data, at)
    // Capture query ownership in the ingestion/drop tick; queued writes must not reinterpret later subscriber/settings changes.
    const forwardQueryReplies = this.shouldAnswerQueriesForLiveChunk(ptyId)
    // Hydrate before tracking live data: publish the seeded state/chain first or a late seed could overwrite live bytes.
    this.maybeHydrateHeadlessFromRenderer(ptyId)
    // The shared tracker processes every title in byte order, preserving coalesced working-to-idle transitions (#1083).
    this.trackHeadlessTerminalData(ptyId, data, outputSequence, forwardQueryReplies, {
      escapeTail,
      ...(oscScan.headlessOscTitle ? { oscTitle: oscScan.headlessOscTitle } : {})
    })

    const pty = this.getOrCreatePtyWorktreeRecord(ptyId)
    const leaves = this.getLeavesForPty(ptyId)
    const ptyPendingAnsiBefore = pty?.tailPendingAnsi ?? null
    const leafMatchesPty =
      pty && leaves.length > 0 ? prepareLeafTailMirrorMatches(pty, leaves) : null
    let ptyTailAfter: ReturnType<typeof appendNormalizedToTailBuffer> | null = null
    let ptyNormalized: ReturnType<typeof normalizeTerminalChunk> | null = null
    if (pty) {
      this.terminalIdentity.setPtyConnected(pty, true)
      pty.disconnectedAt = null
      pty.lastOutputAt = at
      const normalized = normalizeTerminalChunk(data, pty.tailPendingAnsi)
      ptyNormalized = normalized
      if (normalized.text) {
        pty.lastTextOutputAt = at
      }
      pty.tailPendingAnsi = normalized.pendingAnsi
      this.noteCommandPaintMarks(ptyId, observeTerminalCommandPaint(pty, data, normalized.text, at))
      const nextTail = appendNormalizedToTailBuffer(
        pty.tailBuffer,
        pty.tailPartialLine,
        normalized.text,
        pty.tailRedrawCursor,
        normalized.hasVerticalControl,
        pty
      )
      ptyTailAfter = nextTail
      const nextTranscript = appendCompletedTerminalTranscript(
        pty.tailTranscriptBuffer,
        pty.tailTranscriptChars,
        nextTail.newlyCompletedLines,
        nextTail.newCompleteLines,
        pty
      )
      pty.tailBuffer = nextTail.lines
      pty.tailTranscriptBuffer = nextTranscript.lines
      pty.tailTranscriptChars = nextTranscript.characters
      pty.tailPartialLine = nextTail.partialLine
      pty.tailRedrawCursor = nextTail.redrawCursor
      pty.tailTruncated = pty.tailTruncated || nextTail.truncated || nextTranscript.truncated
      pty.tailLinesTotal += nextTail.newCompleteLines
      pty.tailPreview = null
      this.scheduleWaitBlockedCheck(ptyId, normalized.text, at)
    }

    for (let leafIndex = 0; leafIndex < leaves.length; leafIndex += 1) {
      const leaf = leaves[leafIndex]!
      this.recordPtyWorktree(ptyId, leaf.worktreeId, {
        connected: true,
        lastOutputAt: pty?.lastOutputAt ?? at,
        ...(pty ? {} : { preview: readTerminalTailPreview(leaf) }),
        tabId: leaf.tabId,
        paneKey: this.makeRuntimePaneKey(leaf),
        surfaceRecordedAtGraphSequence: this.graphSequence
      })
      this.terminalIdentity.updateLeafConnected(leaf, true)
      leaf.writable = this.graphStatus === 'ready'
      leaf.lastOutputAt = at
      if (pty && ptyTailAfter && leafMatchesPty?.[leafIndex]) {
        // Why: the leaf and PTY record usually mirror the same terminal. Reuse
        // the PTY tail update instead of splitting large output twice.
        leaf.tailBuffer = pty.tailBuffer
        leaf.tailTranscriptBuffer = pty.tailTranscriptBuffer
        leaf.tailTranscriptChars = pty.tailTranscriptChars
        leaf.tailPartialLine = pty.tailPartialLine
        leaf.tailPendingAnsi = pty.tailPendingAnsi
        leaf.tailRedrawCursor = pty.tailRedrawCursor
        leaf.tailTruncated = pty.tailTruncated
        leaf.tailLinesTotal = pty.tailLinesTotal
        leaf.tailPreview = pty.tailPreview
        leaf.waitBlockedAt = pty.waitBlockedAt
        // The PTY wait scan is throttled; copying undefined invalidates the leaf cache for exact recomputation next chunk.
        if (!('tailWaitState' in leaf)) {
          this.terminalIdentity.handleTouches.touchInstallPty(ptyId)
        }
        leaf.tailWaitState = pty.tailWaitState
      } else {
        for (let other = leafIndex + 1; other < leaves.length; other += 1) {
          detachSharedTailRings(leaf, leaves[other]!)
        }
        ensureOwnedTailRings(leaf)
        // Why: the same carried escape prefix normalizes the same chunk identically.
        const normalized =
          ptyNormalized && ptyPendingAnsiBefore === leaf.tailPendingAnsi
            ? ptyNormalized
            : normalizeTerminalChunk(data, leaf.tailPendingAnsi)
        leaf.tailPendingAnsi = normalized.pendingAnsi
        // Materialize prior preview before mutating leaf's rings in place so an erase-to-blank chunk
        // keeps base's exact wait-state fallback regardless of whether anyone read preview earlier.
        const priorPreview = readTerminalTailPreview(leaf)
        const previousWaitState =
          leaf.tailWaitState?.fromTail === true
            ? leaf.tailWaitState
            : computeTerminalTailWaitState(leaf.tailBuffer, leaf.tailPartialLine, priorPreview)
        const nextTail = appendNormalizedToTailBuffer(
          leaf.tailBuffer,
          leaf.tailPartialLine,
          normalized.text,
          leaf.tailRedrawCursor,
          normalized.hasVerticalControl,
          leaf
        )
        const nextTranscript = appendCompletedTerminalTranscript(
          leaf.tailTranscriptBuffer,
          leaf.tailTranscriptChars,
          nextTail.newlyCompletedLines,
          nextTail.newCompleteLines,
          leaf
        )
        const nextWaitState = computeTerminalTailWaitState(
          nextTail.lines,
          nextTail.partialLine,
          priorPreview
        )
        if (tailGainedNewerBlockedReason(previousWaitState, nextWaitState, normalized.text)) {
          leaf.waitBlockedAt = at
        }
        if (!('tailWaitState' in leaf)) {
          this.terminalIdentity.handleTouches.touchInstallPty(ptyId)
        }
        leaf.tailWaitState = nextWaitState
        leaf.tailBuffer = nextTail.lines
        leaf.tailTranscriptBuffer = nextTranscript.lines
        leaf.tailTranscriptChars = nextTranscript.characters
        leaf.tailPartialLine = nextTail.partialLine
        leaf.tailRedrawCursor = nextTail.redrawCursor
        leaf.tailTruncated = leaf.tailTruncated || nextTail.truncated || nextTranscript.truncated
        leaf.tailLinesTotal += nextTail.newCompleteLines
        leaf.tailPreview = null
      }
    }

    // Feed cleanData titles in byte order so coalesced transitions reach waits/delivery; pure OSC 9999 status chunks must not disturb stale-title probes.
    const titleTrackerEntry = this.getOrCreatePtyTitleTrackerEntry(ptyId)
    titleTrackerEntry.applyingChunk = true
    titleTrackerEntry.chunkTouchedSessionTabs = false
    let bobApproval: boolean | undefined
    try {
      for (const payload of agentStatusChunk.payloads) {
        // Execution hosts own OSC 7501 rows and their facet/hook precedence (matching byte-mode pty-output-processor).
        if (!agentStatusChunk.programStatusPayloads?.has(payload)) {
          titleTrackerEntry.pendingFacts.push({ kind: 'agent-status', payload })
        }
      }
      // Background CLI PTYs may lack pane keys; retain first-party status on the always-addressable PTY record.
      recordPtyExplicitAgentStatus(this.ptysById.get(ptyId), agentStatusChunk)
      titleTrackerEntry.tracker.handleChunk(cleanData, {
        titleScanData: titleInput,
        preScannedTitles: titleEntries,
        containsOscIntroducer: cleanHasOscIntroducer,
        programActivity: agentStatusChunk.programActivity
      })
      // Keep Command Code facts in this chunk's batch; exclude OSC 9999 payloads from its bounded text window.
      titleTrackerEntry.commandCodeDetector?.observe(cleanData)
      // Why: Bob has no hook for a pending approval (see bob-approval-prompt.ts); this is the
      // only signal that the pane is blocked on the user, so it emits agent status directly
      // rather than a side-effect fact.
      bobApproval = titleTrackerEntry.bobApprovalDetector?.observe(cleanData)
    } finally {
      titleTrackerEntry.applyingChunk = false
      try {
        // Cross-channel order is status, titles, bell; publish agentStatus:set before pty:sideEffect.
        this.emitTerminalAgentStatusEvents(ptyId, agentStatusChunk)
        const lastPayloadTitleOffset =
          agentStatusChunk.lastPayloadCleanOffset === null
            ? null
            : (previousTitleScanTail?.length ?? 0) + agentStatusChunk.lastPayloadCleanOffset
        this.restoreAgentPromptLifecycleByteOrder(ptyId, titleInput, lastPayloadTitleOffset)
        // Why last: the modal is still on screen, so a same-chunk OSC status must not land after it.
        if (bobApproval) {
          this.emitBobApprovalWaiting(ptyId)
        }
      } finally {
        // Always flush, even after tracker exceptions, so facts cannot leak into the next chunk's seq.
        this.flushPendingTerminalSideEffectFacts(ptyId, titleTrackerEntry)
      }
    }
    // OSC 9999 already republishes via store changes; only title changes need another session publish.
    if (titleTrackerEntry.chunkTouchedSessionTabs) {
      this.touchMobileSessionSnapshotsForPty(ptyId)
    }

    this.terminalStreamConsumers.publish(ptyId, data, () => ({
      seq: outputSequence,
      rawLength: sequenceChars,
      ...(transformed ? { transformed: true } : {}),
      ...(cwdChanged && cwd !== null ? { cwd } : {})
    }))
    return outputSequence
  }
}
