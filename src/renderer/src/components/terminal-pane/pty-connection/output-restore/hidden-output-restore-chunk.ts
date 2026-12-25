import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'

import { HIDDEN_OUTPUT_RESTORE_PENDING_CHARS } from './hidden-output-restore-limits'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type {
  RestoredSnapshotBaseline,
  PaneSessionBase,
  HiddenRestoreProgress
} from '../pane-session-field-groups'
import type { PaneCapabilityReplies } from '../emulation/pane-capability-replies'
import type { PendingHiddenOutputRestoreChunk } from './pending-hidden-output-restore-chunk'
import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences
} from '../../../../../../shared/terminal/protocol/queries/terminal-reply-query-scan'
import {
  isPrimaryDeviceAttributesQuerySequence,
  isTerminalPixelSizeQuerySequence
} from '../../../../../../shared/terminal/protocol/queries/terminal-reply-query-extraction'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { writeXtermParseBarrier } from '@/lib/pane-manager/terminal-output/xterm-parse-barrier'
import { replyTerminalPixelSizeQuery } from '../../emulation/terminal-capability-replies'

type RestoredSnapshotReconciliation =
  | { action: 'write'; data: string; meta: PtyDataMeta | undefined }
  | { action: 'drop-duplicate' }
  | { action: 'force-fresh-restore' }

export type HiddenOutputRestoreChunk = {
  answerSnapshotCoveredQueries: (
    chunk: PendingHiddenOutputRestoreChunk,
    snapshotSeq: number | null | undefined
  ) => void
  queueLiveChunkDuringRestore: (data: string, meta?: PtyDataMeta) => void
  getChunkDataAfterSnapshot: (
    chunk: PendingHiddenOutputRestoreChunk,
    snapshotSeq: number | undefined
  ) => string | null
  reconcileChunkAgainstRestoredSnapshot: (
    data: string,
    meta: PtyDataMeta | undefined
  ) => RestoredSnapshotReconciliation
}

type HiddenOutputRestoreChunkSession = PaneSessionBase &
  RestoredSnapshotBaseline &
  HiddenOutputRestoreChunk &
  HiddenRestoreProgress &
  PaneCapabilityReplies &
  Pick<
    ConnectPanePtySession,
    | 'transportStreamGeneration'
    | 'canUseHiddenOutputSnapshot'
    | 'clearHiddenOutputRestoreState'
    | 'hiddenOutputRestorePendingOverflow'
    | 'salvageRendererQueriesFromDiscardedRestoreData'
    | 'armHiddenOutputRestoreForegroundDeadline'
    | 'hiddenOutputRestorePendingChars'
    | 'hiddenOutputRestorePendingChunks'
  >

export function bindHiddenOutputRestoreChunk(session: HiddenOutputRestoreChunkSession): void {
  let coveredQueryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  let coveredQueryPtyId: string | null = null
  let coveredQueryGeneration: number | undefined
  let coveredQueryHighWater = 0
  let coveredQuerySnapshotSeq = 0
  session.answerSnapshotCoveredQueries = function (
    chunk: PendingHiddenOutputRestoreChunk,
    snapshotSeq: number | null | undefined
  ): void {
    if (typeof chunk.seq !== 'number' || typeof snapshotSeq !== 'number') {
      return
    }
    const rawLength = chunk.rawLength ?? chunk.data.length
    const startSeq = chunk.seq - rawLength
    const coveredLength = Math.min(rawLength, snapshotSeq - startSeq)
    if (coveredLength <= 0 || (rawLength !== chunk.data.length && coveredLength < rawLength)) {
      return
    }
    const ptyId = session.transport.getPtyId()
    if (
      ptyId !== coveredQueryPtyId ||
      session.transportStreamGeneration !== coveredQueryGeneration ||
      snapshotSeq < coveredQuerySnapshotSeq
    ) {
      coveredQueryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
      coveredQueryPtyId = ptyId
      coveredQueryGeneration = session.transportStreamGeneration
      coveredQueryHighWater = 0
    }
    coveredQuerySnapshotSeq = snapshotSeq
    const coveredEndSeq = startSeq + coveredLength
    if (coveredEndSeq <= coveredQueryHighWater) {
      return
    }
    const mapsToSeq = rawLength === chunk.data.length
    const scanStartSeq = mapsToSeq ? Math.max(startSeq, coveredQueryHighWater) : startSeq
    const scan = scanTerminalReplyQuerySequences(
      chunk.data.slice(scanStartSeq - startSeq, coveredLength),
      scanStartSeq,
      mapsToSeq ? coveredQueryScan : EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
    )
    coveredQueryHighWater = coveredEndSeq
    coveredQueryScan = mapsToSeq ? scan.state : EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
    const answeredQueries = scan.queries.filter(
      (query) =>
        isTerminalPixelSizeQuerySequence(query.data) ||
        isPrimaryDeviceAttributesQuerySequence(query.data)
    )
    if (answeredQueries.length > 0) {
      const streamGeneration = session.transportStreamGeneration
      // Drain earlier reports without disturbing the snapshot's incomplete parser tail.
      flushTerminalOutput(session.pane.terminal)
      writeXtermParseBarrier(session.pane.terminal, () => {
        if (
          session.disposed ||
          session.transport.getPtyId() !== ptyId ||
          session.transportStreamGeneration !== streamGeneration
        ) {
          return
        }
        for (const query of answeredQueries) {
          if (
            !replyTerminalPixelSizeQuery(
              session.pane.terminal,
              session.sendDesktopQueryReplyImmediate,
              query.data
            )
          ) {
            session.terminalCapabilityRepliesDisposable.replyPrimaryDeviceAttributesQuery()
          }
        }
      })
    }
  }

  session.queueLiveChunkDuringRestore = function (data: string, meta?: PtyDataMeta): void {
    if (!data) {
      return
    }
    const ptyId = session.transport.getPtyId()
    if (!session.canUseHiddenOutputSnapshot(ptyId)) {
      return
    }
    if (session.hiddenOutputRestorePtyId !== null && session.hiddenOutputRestorePtyId !== ptyId) {
      session.clearHiddenOutputRestoreState()
    }
    session.hiddenOutputRestorePtyId = ptyId
    session.hiddenOutputRestoreNeeded = true
    if (session.hiddenOutputRestorePendingOverflow) {
      // Why: the overflow latch discards everything queued at the next drain, so queueing more only grows the discard; salvage queries, drop content.
      session.salvageRendererQueriesFromDiscardedRestoreData(data)
      session.armHiddenOutputRestoreForegroundDeadline()
      return
    }
    if (
      session.hiddenOutputRestorePendingChars + data.length >
      HIDDEN_OUTPUT_RESTORE_PENDING_CHARS
    ) {
      const discardedChunks = session.hiddenOutputRestorePendingChunks
      session.hiddenOutputRestorePendingChunks = []
      session.hiddenOutputRestorePendingChars = 0
      session.hiddenOutputRestorePendingOverflow = true
      for (const chunk of discardedChunks) {
        session.salvageRendererQueriesFromDiscardedRestoreData(chunk.data)
      }
      session.salvageRendererQueriesFromDiscardedRestoreData(data)
      session.armHiddenOutputRestoreForegroundDeadline()
      return
    }
    const pending: PendingHiddenOutputRestoreChunk = { data }
    if (typeof meta?.seq === 'number') {
      pending.seq = meta.seq
    }
    if (typeof meta?.rawLength === 'number') {
      pending.rawLength = meta.rawLength
    }
    if (meta?.midEscape) {
      pending.midEscape = meta.midEscape
    }
    session.hiddenOutputRestorePendingChunks.push(pending)
    session.hiddenOutputRestorePendingChars += data.length
    session.armHiddenOutputRestoreForegroundDeadline()
  }

  session.getChunkDataAfterSnapshot = function (
    chunk: PendingHiddenOutputRestoreChunk,
    snapshotSeq: number | undefined
  ): string | null {
    if (typeof snapshotSeq !== 'number' || typeof chunk.seq !== 'number') {
      return chunk.data
    }
    const rawLength = chunk.rawLength ?? chunk.data.length
    const startSeq = chunk.seq - rawLength
    if (snapshotSeq >= chunk.seq) {
      return ''
    }
    if (snapshotSeq <= startSeq) {
      return chunk.data
    }
    const offset = snapshotSeq - startSeq
    if (rawLength !== chunk.data.length) {
      return null
    }
    return chunk.data.slice(offset)
  }

  // Why: same slicing as session.getChunkDataAfterSnapshot but for post-restore live chunks, which main's ACK backlog can still deliver at/before the snapshot seq (and can trim seq ranges silently).
  session.reconcileChunkAgainstRestoredSnapshot = function (
    data: string,
    meta: PtyDataMeta | undefined
  ): RestoredSnapshotReconciliation {
    if (session.restoredSnapshotBaselineSeq === null) {
      return { action: 'write', data, meta }
    }
    if (session.transport.getPtyId() !== session.restoredSnapshotBaselinePtyId) {
      session.clearRestoredSnapshotBaseline()
      return { action: 'write', data, meta }
    }
    if (typeof meta?.seq !== 'number') {
      // Why: seq-less chunks (no runtime metering) can't be reconciled; pass them through like session.getChunkDataAfterSnapshot.
      return { action: 'write', data, meta }
    }
    if (
      session.restoredSnapshotDeliveryWindowStartSeq !== null &&
      meta.seq <= session.restoredSnapshotDeliveryWindowStartSeq
    ) {
      // Why: all still-deliverable bytes started after this seq and delivery is in-order, so this can't be a backlog dup — it's a new seq domain; retire the baseline and write.
      session.clearRestoredSnapshotBaseline()
      return { action: 'write', data, meta }
    }
    const rawLength = meta.rawLength ?? data.length
    const startSeq = meta.seq - rawLength
    const expectedStartSeq = session.restoredSnapshotExpectedStartSeq
    session.restoredSnapshotExpectedStartSeq = Math.max(expectedStartSeq ?? meta.seq, meta.seq)
    if (expectedStartSeq !== null && startSeq > expectedStartSeq) {
      // Why: the chunk starts past the continuity point — bytes between were dropped (pending-cap trim); only a fresh snapshot heals the gap.
      return { action: 'force-fresh-restore' }
    }
    if (meta.seq <= session.restoredSnapshotBaselineSeq) {
      session.answerSnapshotCoveredQueries(
        { data, seq: meta.seq, rawLength },
        session.restoredSnapshotBaselineSeq
      )
      return { action: 'drop-duplicate' }
    }
    if (startSeq >= session.restoredSnapshotBaselineSeq) {
      return { action: 'write', data, meta }
    }
    if (rawLength !== data.length) {
      // Why: renderer-only OSC stripping makes raw seq offsets unmappable onto cleaned text; refetch instead of risking duplicate output.
      return { action: 'force-fresh-restore' }
    }
    const sliced = data.slice(session.restoredSnapshotBaselineSeq - startSeq)
    session.answerSnapshotCoveredQueries(
      { data, seq: meta.seq, rawLength },
      session.restoredSnapshotBaselineSeq
    )
    return {
      action: 'write',
      data: sliced,
      // Why: keep seq metadata consistent with the sliced payload so a later queue drain slices against accurate offsets.
      meta: { ...meta, rawLength: sliced.length }
    }
  }
}
