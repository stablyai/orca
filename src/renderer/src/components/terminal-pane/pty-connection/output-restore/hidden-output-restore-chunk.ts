import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase, HiddenRestoreProgress } from '../pane-session-field-groups'
import type { RestoredSnapshotReconciliation } from './restored-snapshot-baseline'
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
import { CoveredOutputSignals } from '../../../../../../shared/terminal/output/terminal-covered-output-signals'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { escapeTailBeforeCut } from '../../pty-transport/delivery/terminal-stream-position'
import { createAgentStatusOscProcessor } from '../../../../../../shared/agent-status/transport/agent-status-osc'
import { writeXtermParseBarrier } from '@/lib/pane-manager/terminal-output/xterm-parse-barrier'
import { replyTerminalPixelSizeQuery } from '../../emulation/terminal-capability-replies'

// eslint-disable-next-line no-control-regex -- terminal control sequences
const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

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
  /** For a chunk no repaint can replace: also cuts one this app took status reports out of. */
  getLastCopyAfterSnapshot: (
    chunk: PendingHiddenOutputRestoreChunk,
    snapshotSeq: number | undefined
  ) => string
  reconcileChunkAgainstRestoredSnapshot: (
    data: string,
    meta: PtyDataMeta | undefined
  ) => RestoredSnapshotReconciliation
}

type HiddenOutputRestoreChunkSession = PaneSessionBase &
  HiddenOutputRestoreChunk &
  HiddenRestoreProgress &
  PaneCapabilityReplies &
  Pick<
    ConnectPanePtySession,
    | 'transportStreamGeneration'
    | 'replayPayloadGeneration'
    | 'canUseHiddenOutputSnapshot'
    | 'clearHiddenOutputRestoreState'
    | 'restoredSnapshot'
    | 'hiddenRestoreQueue'
    | 'writePtyOutputToXterm'
    | 'salvageRendererQueriesFromDiscardedRestoreData'
    | 'armHiddenOutputRestoreForegroundDeadline'
  >

export function bindHiddenOutputRestoreChunk(session: HiddenOutputRestoreChunkSession): void {
  let coveredQueryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  let coveredQueryPtyId: string | null = null
  let coveredQueryGeneration: number | undefined
  let coveredQueryHighWater = 0
  let coveredQuerySnapshotSeq = 0
  let pushedImage: {
    ptyId: string | null
    endSeq: number
    readThrough: number
    isEscapeCancelled: boolean
  } = {
    ptyId: null,
    endSeq: 0,
    readThrough: 0,
    isEscapeCancelled: false
  }
  let pushedImageSignals = new CoveredOutputSignals()

  /** The pane never writes output that a pushed image replaced, so the terminal still needs its clipboard writes and the like. */
  function writeSignalsBehindPushedImage(
    chunk: PendingHiddenOutputRestoreChunk,
    startSeq: number
  ): void {
    const endSeq = chunk.coveredThroughSeq
    const text = chunk.unstrippedData ?? chunk.data
    if (endSeq === undefined || chunk.seq === undefined) {
      return
    }
    const ptyId = session.transport.getPtyId()
    if (pushedImage.ptyId !== ptyId || pushedImage.endSeq !== endSeq) {
      pushedImage = { ptyId, endSeq, readThrough: 0, isEscapeCancelled: false }
      pushedImageSignals = new CoveredOutputSignals()
    }
    const readFrom = Math.max(startSeq, pushedImage.readThrough)
    const readTo = Math.min(chunk.seq, endSeq)
    if (readTo <= readFrom) {
      return
    }
    pushedImage.readThrough = readTo
    const mapsToSeq = chunk.seq - startSeq === text.length
    const covered = mapsToSeq
      ? text.slice(readFrom - startSeq, readTo - startSeq)
      : readTo === chunk.seq
        ? text
        : ''
    // The byte observers saw the whole chunk; only the terminal's own handlers did not.
    let output = pushedImageSignals.read(covered).match(OSC_SEQUENCE)?.join('') ?? ''
    if (output) {
      output = `\x18${output}`
      pushedImage.isEscapeCancelled = true
    }
    if (readTo === endSeq && pushedImage.isEscapeCancelled) {
      output += pushedImageSignals.openSequence
    }
    if (output) {
      session.writePtyOutputToXterm(output, true)
    }
  }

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
    if (coveredLength <= 0) {
      return
    }
    writeSignalsBehindPushedImage(chunk, startSeq)
    if (rawLength !== chunk.data.length && coveredLength < rawLength) {
      return
    }
    const ptyId = session.transport.getPtyId()
    if (
      rawLength === chunk.data.length &&
      session.restoredSnapshot.takeOmittedEscapeTailAt(snapshotSeq)
    ) {
      const escapeTail = escapeTailBeforeCut(chunk.data.slice(coveredLength), chunk)
      if (escapeTail) {
        session.writePtyOutputToXterm(escapeTail, true)
      }
    }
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
    if (session.hiddenRestore.ptyId !== null && session.hiddenRestore.ptyId !== ptyId) {
      session.clearHiddenOutputRestoreState()
    }
    session.hiddenRestore.owe(ptyId)
    const pending: PendingHiddenOutputRestoreChunk = {
      data,
      imagesBefore: session.replayPayloadGeneration
    }
    if (typeof meta?.seq === 'number') {
      pending.seq = meta.seq
    }
    if (typeof meta?.rawLength === 'number') {
      pending.rawLength = meta.rawLength
    }
    if (meta?.midEscape) {
      pending.midEscape = meta.midEscape
    }
    if (meta?.unstrippedData) {
      pending.unstrippedData = meta.unstrippedData
    }
    for (const chunk of session.hiddenRestoreQueue.push(pending)) {
      session.salvageRendererQueriesFromDiscardedRestoreData(chunk.data)
    }
    session.armHiddenOutputRestoreForegroundDeadline()
  }

  session.getChunkDataAfterSnapshot = function (
    chunk: PendingHiddenOutputRestoreChunk,
    snapshotSeq: number | undefined
  ): string | null {
    const coveredSeq = Math.max(snapshotSeq ?? 0, chunk.coveredThroughSeq ?? 0)
    if (coveredSeq === 0 || typeof chunk.seq !== 'number') {
      return chunk.data
    }
    const rawLength = chunk.rawLength ?? chunk.data.length
    const startSeq = chunk.seq - rawLength
    if (coveredSeq >= chunk.seq) {
      return ''
    }
    if (coveredSeq <= startSeq) {
      return chunk.data
    }
    const offset = coveredSeq - startSeq
    if (rawLength !== chunk.data.length) {
      return null
    }
    return chunk.data.slice(offset)
  }

  session.getLastCopyAfterSnapshot = function (chunk, snapshotSeq): string {
    const uncovered = session.getChunkDataAfterSnapshot(chunk, snapshotSeq)
    if (uncovered !== null) {
      return uncovered
    }
    const { unstrippedData, seq } = chunk
    if (unstrippedData === undefined || seq === undefined) {
      return chunk.data
    }
    const cut =
      Math.max(snapshotSeq ?? 0, chunk.coveredThroughSeq ?? 0) - (seq - unstrippedData.length)
    const stripStatusReports = createAgentStatusOscProcessor()
    stripStatusReports(unstrippedData.slice(0, cut))
    return stripStatusReports(unstrippedData.slice(cut)).cleanData
  }

  // Why: same slicing as session.getChunkDataAfterSnapshot but for post-restore live chunks, which main's ACK backlog can still deliver at/before the snapshot seq (and can trim seq ranges silently).
  session.reconcileChunkAgainstRestoredSnapshot = function (
    data: string,
    meta: PtyDataMeta | undefined
  ): RestoredSnapshotReconciliation {
    return session.restoredSnapshot.reconcile(
      session.transport.getPtyId(),
      data,
      meta,
      (snapshotSeq) =>
        session.answerSnapshotCoveredQueries(
          { data, seq: meta?.seq, rawLength: meta?.rawLength },
          snapshotSeq
        )
    )
  }
}
