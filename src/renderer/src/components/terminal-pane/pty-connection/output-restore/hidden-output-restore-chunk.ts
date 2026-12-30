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
import { isPrimaryDeviceAttributesQuerySequence } from '../../../../../../shared/terminal/protocol/queries/terminal-reply-query-extraction'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { writeXtermParseBarrier } from '@/lib/pane-manager/terminal-output/xterm-parse-barrier'
import {
  replyTerminalPixelSizeQuery,
  sendTerminalOscColorQueryReplies,
  terminalColorSchemeReply
} from '../../emulation/terminal-capability-replies'
import { replyDroppedXtermQuery } from '../../emulation/dropped-query-replies'
import { isPaneReplaying } from '@/lib/pane-manager/terminal-replay/replay-guard'

const MAX_DROPPED_WRITE_QUERIES = 64

export type HiddenOutputRestoreChunk = {
  answerDroppedQuery: (query: string) => void
  answerQueriesInDroppedWrites: (writes: readonly { data: string }[]) => void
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
    | 'salvageRendererQueriesFromDiscardedRestoreData'
    | 'armHiddenOutputRestoreForegroundDeadline'
    | 'shouldAnswerPaneOscColorQueries'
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
    if (scan.queries.length > 0) {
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
        for (const query of scan.queries) {
          session.answerDroppedQuery(query.data)
        }
      })
    }
  }

  // A program can wait forever for any of these, so a dropped query gets the answer it would get if drawn.
  session.answerDroppedQuery = function (query: string): void {
    const { terminal } = session.pane
    const send = session.sendDesktopQueryReplyImmediate
    if (isPrimaryDeviceAttributesQuerySequence(query)) {
      session.terminalCapabilityRepliesDisposable.replyPrimaryDeviceAttributesQuery()
    } else if (query === '\x1b[?996n') {
      send(terminalColorSchemeReply(terminal))
    } else if (query.startsWith('\x1b]')) {
      if (session.shouldAnswerPaneOscColorQueries()) {
        sendTerminalOscColorQueryReplies(query, terminal, send)
      }
    } else if (!replyTerminalPixelSizeQuery(terminal, send, query)) {
      replyDroppedXtermQuery(
        terminal,
        query,
        send,
        isPaneReplaying(session.deps.replayingPanesRef, session.pane.id)
      )
    }
  }

  // xterm would have answered these when it parsed them; writes thrown away before that still owe the answers.
  session.answerQueriesInDroppedWrites = function (writes: readonly { data: string }[]): void {
    let state = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
    let start = 0
    const queries: string[] = []
    for (const { data } of writes) {
      const scan = scanTerminalReplyQuerySequences(data, start, state)
      start += data.length
      state = scan.state
      queries.push(...scan.queries.map((query) => query.data))
    }
    for (const query of queries.slice(-MAX_DROPPED_WRITE_QUERIES)) {
      session.answerDroppedQuery(query)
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
    if (session.hiddenRestoreQueue.overflowed) {
      // Why: the overflow latch discards everything queued at the next drain, so queueing more only grows the discard; salvage queries, drop content.
      session.salvageRendererQueriesFromDiscardedRestoreData(data)
      session.armHiddenOutputRestoreForegroundDeadline()
      return
    }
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
    if (!session.hiddenRestoreQueue.push(pending)) {
      for (const chunk of session.hiddenRestoreQueue.takeAllAsOverflow()) {
        session.salvageRendererQueriesFromDiscardedRestoreData(chunk.data)
      }
      session.salvageRendererQueriesFromDiscardedRestoreData(data)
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
