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
import { createImageSignalWriter } from './hidden-output-image-signals'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import {
  escapeTailBeforeCut,
  sliceFromCharacter
} from '../../pty-transport/delivery/terminal-stream-position'
import { createAgentStatusOscProcessor } from '#shared/agent-status/transport/agent-status-osc'
import { writeXtermParseBarrier } from '@/lib/pane-manager/terminal-output/xterm-parse-barrier'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { replyTerminalPixelSizeQuery } from '../../emulation/terminal-capability-replies'

// eslint-disable-next-line no-control-regex -- terminal control sequences
const STATUS_REPORT = /^\x1b\]0*9999;/

export type HiddenOutputRestoreChunk = {
  answerSnapshotCoveredQueries: (
    chunk: PendingHiddenOutputRestoreChunk,
    snapshotSeq: number | null | undefined
  ) => void
  /** The same for output that just arrived: what is in it comes after what is in the output that waits. */
  answerArrivedCoveredQueries: (
    chunk: PendingHiddenOutputRestoreChunk,
    snapshotSeq: number | undefined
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
  ) => { data: string; delivered: PendingHiddenOutputRestoreChunk }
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
    | 'shownImageEscape'
    | 'hiddenRestoreQueue'
    | 'writePtyOutputToXterm'
    | 'salvageRendererQueriesFromDiscardedRestoreData'
    | 'armHiddenOutputRestoreForegroundDeadline'
  >

/** The last `restLength` characters of what a chunk arrived as, and the unfinished escape that the part before them ends in. */
function cutSentOutput(
  { data: shownToPane, midEscape }: PendingHiddenOutputRestoreChunk,
  sent: string,
  restLength: number
): { rest: string; escapeTail: string; statusTail: string; data: string } {
  const rest = sliceFromCharacter(sent, sent.length - restLength)
  const shown = sent.slice(0, sent.length - rest.length)
  const tail = escapeTailBeforeCut(rest, { data: sent, midEscape })
  const stripStatusReports = createAgentStatusOscProcessor()
  // Not `tail`: a long one was replaced by a stand-in.
  const unfinished = shown.slice(shown.lastIndexOf('\x1b'))
  const isStatusReport = tail !== '' && !stripStatusReports(shown).cleanData.endsWith(unfinished)
  const { cleanData } = stripStatusReports(rest)
  if (isStatusReport) {
    // Behind an image that ends in the report, the app leaves the rest to xterm, which then needs the start.
    const unread = createAgentStatusOscProcessor()(rest).cleanData
    const isLeftToXterm = unread !== '' && shownToPane.endsWith(unread)
    return {
      rest,
      escapeTail: '',
      statusTail: tail,
      data: isLeftToXterm ? unread : `\x18${cleanData}`
    }
  }
  // The app reads the rest of a status report, so its end never reaches xterm, which may hold the start.
  return { rest, escapeTail: tail, statusTail: '', data: cleanData }
}

export function bindHiddenOutputRestoreChunk(session: HiddenOutputRestoreChunkSession): void {
  let coveredQueryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  let coveredQueryPtyId: string | null = null
  let coveredQueryGeneration: number | undefined
  let coveredQueryHighWater = 0
  let coveredQuerySnapshotSeq = 0
  const writeSignalsBehindImage = createImageSignalWriter(session)

  /** An image tells only the last escape, which can be the first half of a string's end. Older hosts can tell none. */
  function finishEscapeOfImage(
    chunk: PendingHiddenOutputRestoreChunk,
    sent: string | null,
    restLength: number,
    imageSeq: number,
    openEscape: string
  ): void {
    const { isPushed, tail } = session.shownImageEscape
    if (!isPushed) {
      if (sent !== null && session.shownImageEscape.hidesStringAt(imageSeq)) {
        const rest = sliceFromCharacter(sent, sent.length - restLength)
        const tailInChunk = escapeTailBeforeCut(rest, { data: sent, midEscape: chunk.midEscape })
        // The string can begin before this chunk.
        const string = tailInChunk.length > 1 ? tailInChunk : openEscape
        // The app may keep back that ESC with all that follows it, so the string ends here.
        if (string.length > 1 && !STATUS_REPORT.test(string)) {
          session.writePtyOutputToXterm(`${string}\\`, true)
        }
      }
      return
    }
    if (!session.restoredSnapshot.takeOmittedEscapeTailAt(imageSeq) && tail !== '\x1b') {
      return
    }
    const cut = sent === null ? null : cutSentOutput(chunk, sent, restLength)
    // The app takes the rest of a status report out of the output, unless this block still has the start in it.
    const statusTail = sent === chunk.data ? cut?.statusTail : ''
    const escapeTail = cut?.escapeTail || (cut?.statusTail ? statusTail : openEscape)
    if (escapeTail && escapeTail !== tail) {
      session.writePtyOutputToXterm(`${tail && '\x18'}${escapeTail}`, true)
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
    const openEscape = writeSignalsBehindImage(chunk, startSeq, snapshotSeq)
    if (startSeq + coveredLength === snapshotSeq) {
      const sent = chunk.unstrippedData ?? (rawLength === chunk.data.length ? chunk.data : null)
      finishEscapeOfImage(chunk, sent, rawLength - coveredLength, snapshotSeq, openEscape)
    }
    const text = chunk.unstrippedData?.slice(-rawLength) ?? chunk.data
    const mapsToSeq = rawLength === text.length
    if (!mapsToSeq && coveredLength < rawLength) {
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
    const heldBefore = chunk.unstrippedData?.slice(0, -rawLength) ?? chunk.escapeBefore
    if (heldBefore !== undefined && startSeq !== coveredQueryHighWater) {
      // The start of an escape that the reader held back, or the pane wrote, belongs to no earlier chunk seen here.
      coveredQueryScan = scanTerminalReplyQuerySequences(
        heldBefore,
        startSeq - heldBefore.length,
        EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
      ).state
    }
    const scanStartSeq = mapsToSeq ? Math.max(startSeq, coveredQueryHighWater) : startSeq
    const scan = scanTerminalReplyQuerySequences(
      text.slice(scanStartSeq - startSeq, coveredLength),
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

  session.answerArrivedCoveredQueries = function (chunk, snapshotSeq) {
    if (snapshotSeq === undefined) {
      return
    }
    if (session.hiddenRestoreQueue.chunks.length === 0) {
      session.answerSnapshotCoveredQueries(chunk, snapshotSeq)
      return
    }
    pushToRestoreQueue({
      ...chunk,
      coveredThroughSeq: snapshotSeq,
      imagesBefore: session.replayPayloadGeneration,
      isShownPart: true
    })
  }

  function pushToRestoreQueue(pending: PendingHiddenOutputRestoreChunk): void {
    for (const chunk of session.hiddenRestoreQueue.push(pending)) {
      session.salvageRendererQueriesFromDiscardedRestoreData(chunk.data)
    }
  }

  session.queueLiveChunkDuringRestore = function (data: string, meta?: PtyDataMeta): void {
    // A part of a status report draws nothing, but what an image shows is read through without gaps.
    if (!data && !meta?.unstrippedData) {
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
    if (meta?.standInAfterImages !== undefined) {
      pending.standInAfterImages = meta.standInAfterImages
    }
    if (meta?.unstrippedData) {
      pending.unstrippedData = meta.unstrippedData
    }
    if (meta?.escapeBefore) {
      pending.escapeBefore = meta.escapeBefore
    }
    pushToRestoreQueue(pending)
    session.armHiddenOutputRestoreForegroundDeadline()
  }

  session.getChunkDataAfterSnapshot = function (
    chunk: PendingHiddenOutputRestoreChunk,
    snapshotSeq: number | undefined
  ): string | null {
    if (chunk.isShownPart) {
      return ''
    }
    const coveredSeq = Math.max(snapshotSeq ?? 0, chunk.coveredThroughSeq ?? 0)
    if (coveredSeq === 0 || typeof chunk.seq !== 'number' || !chunk.data) {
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
    // An escape that the reader held back can shift the text without changing its length.
    if (rawLength !== chunk.data.length || chunk.unstrippedData !== undefined) {
      return null
    }
    return sliceFromCharacter(chunk.data, offset)
  }

  /** The part behind the image as a delivery of its own, when it goes on with the escape that the image ends in. */
  function restOfImageEscape(
    chunk: PendingHiddenOutputRestoreChunk,
    rest: string
  ): PendingHiddenOutputRestoreChunk | null {
    const { seq } = chunk
    if (
      seq === undefined ||
      rest.length >= chunk.data.length ||
      !isRemoteRuntimePtyId(session.transport.getPtyId())
    ) {
      return null
    }
    const escape = escapeTailBeforeCut(rest, chunk)
    const imageTail = escape.endsWith('\x1b') ? '\x1b' : escape
    return session.shownImageEscape.endsAt(seq - rest.length, imageTail)
      ? { data: rest, seq, rawLength: rest.length }
      : null
  }

  session.getLastCopyAfterSnapshot = function (chunk, snapshotSeq) {
    const uncovered = session.getChunkDataAfterSnapshot(chunk, snapshotSeq)
    if (uncovered !== null) {
      return { data: uncovered, delivered: restOfImageEscape(chunk, uncovered) ?? chunk }
    }
    const { unstrippedData, seq } = chunk
    if (unstrippedData === undefined || seq === undefined) {
      return { data: chunk.data, delivered: chunk }
    }
    const { rest, escapeTail, statusTail, data } = cutSentOutput(
      chunk,
      unstrippedData,
      seq - Math.max(snapshotSeq ?? 0, chunk.coveredThroughSeq ?? 0)
    )
    return {
      data,
      delivered: {
        data,
        seq,
        rawLength: rest.length,
        ...(escapeTail ? { midEscape: true, cutEscapeTail: escapeTail } : {}),
        ...(data === rest ? {} : { unstrippedData: escapeTail + statusTail + rest })
      }
    }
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
        session.answerArrivedCoveredQueries(
          {
            data,
            seq: meta?.seq,
            rawLength: meta?.rawLength,
            unstrippedData: meta?.unstrippedData,
            escapeBefore: meta?.escapeBefore
          },
          snapshotSeq
        ),
      (snapshotSeq) => {
        const arrived = { data, ...meta }
        const cut = session.getLastCopyAfterSnapshot(arrived, snapshotSeq)
        if (cut.delivered === arrived) {
          // An image that ends inside the first character leaves it whole.
          const isWhole = session.getChunkDataAfterSnapshot(arrived, snapshotSeq) === data
          return data && isWhole && meta ? { data, meta } : null
        }
        const { seq, rawLength, unstrippedData } = cut.delivered
        return {
          data: cut.data,
          meta: { seq, rawLength, unstrippedData, background: meta?.background }
        }
      }
    )
  }
}
