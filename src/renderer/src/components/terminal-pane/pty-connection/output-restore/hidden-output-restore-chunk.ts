import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase, HiddenRestoreProgress } from '../pane-session-field-groups'
import type { RestoredSnapshotReconciliation } from './restored-snapshot-baseline'
import type { PaneCapabilityReplies } from '../emulation/pane-capability-replies'
import type { PendingHiddenOutputRestoreChunk } from './pending-hidden-output-restore-chunk'
import type { CoveredOutputOptions } from './pane-unwritten-output'
import {
  isPrimaryDeviceAttributesQuerySequence,
  isTerminalPixelSizeQuerySequence
} from '../../../../../../shared/terminal/protocol/queries/terminal-reply-query-extraction'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { sliceFromCharacter } from '../../pty-transport/delivery/terminal-stream-position'
import { createAgentStatusOscProcessor } from '#shared/agent-status/transport/agent-status-osc'
import { writeXtermParseBarrier } from '@/lib/pane-manager/terminal-output/xterm-parse-barrier'
import { replyTerminalPixelSizeQuery } from '../../emulation/terminal-capability-replies'

/** What to write of a chunk, and the delivery that it is part of. */
export type UncoveredOutput = { data: string; delivered: PendingHiddenOutputRestoreChunk }

export type HiddenOutputRestoreChunk = {
  /** An image shows the output up to `seq`, so the terminal gets only what the image does not show of it. */
  settleCoveredOutput: (seq: number | undefined, options?: CoveredOutputOptions) => void
  queueLiveChunkDuringRestore: (data: string, meta?: PtyDataMeta) => void
  /** The part that no image shows; null when there is no place to cut at. */
  getChunkAfterSnapshot: (
    chunk: PendingHiddenOutputRestoreChunk,
    snapshotSeq: number | undefined
  ) => UncoveredOutput | null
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
    | 'unwrittenOutput'
    | 'hiddenRestoreQueue'
    | 'reattachDeferral'
    | 'writePtyOutputToXterm'
    | 'salvageRendererQueriesFromDiscardedRestoreData'
    | 'armHiddenOutputRestoreForegroundDeadline'
  >

export function bindHiddenOutputRestoreChunk(session: HiddenOutputRestoreChunkSession): void {
  session.settleCoveredOutput = function (seq, options = {}): void {
    const ptyId = session.transport.getPtyId()
    const streamGeneration = session.transportStreamGeneration
    const { image = Infinity } = options
    const held = [
      ...session.hiddenRestoreQueue.chunks,
      ...(options.isPaint ? session.reattachDeferral.chunks : [])
    ]
    const waiting = (options.waiting ?? held).filter(({ imagesBefore = 0 }) => imagesBefore < image)
    session.unwrittenOutput.noteStream(ptyId, streamGeneration)
    const { text, queries } = session.unwrittenOutput.takeCovered(seq, options, waiting)
    if (text) {
      session.writePtyOutputToXterm(text, true)
    }
    if (text || queries.length > 0) {
      flushTerminalOutput(session.pane.terminal)
    }
    const answeredQueries = queries.filter(
      (query) =>
        isTerminalPixelSizeQuerySequence(query) || isPrimaryDeviceAttributesQuerySequence(query)
    )
    if (answeredQueries.length === 0) {
      return
    }
    // Behind the reports that are on their way.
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
            query
          )
        ) {
          session.terminalCapabilityRepliesDisposable.replyPrimaryDeviceAttributesQuery()
        }
      }
    })
  }

  session.queueLiveChunkDuringRestore = function (data: string, meta?: PtyDataMeta): void {
    // A part of a status report draws nothing, but the output behind it has no gap.
    if (!data && meta?.unstrippedData === undefined) {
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
    const { background: _background, droppedOutput: _dropped, ...place } = meta ?? {}
    const chunk = { ...place, data, imagesBefore: session.replayPayloadGeneration }
    const evicted = session.hiddenRestoreQueue.push(chunk)
    for (const discarded of evicted) {
      session.salvageRendererQueriesFromDiscardedRestoreData(
        session.unwrittenOutput.takeUnanswered(discarded)
      )
    }
    if (evicted.length > 0) {
      const lastSeq = evicted.findLast(({ seq }) => seq !== undefined)?.seq
      session.settleCoveredOutput(lastSeq, { hasColors: true, waiting: evicted })
    }
    session.armHiddenOutputRestoreForegroundDeadline()
  }

  session.getChunkAfterSnapshot = function (chunk, snapshotSeq) {
    const { data, seq, unstrippedData, coveredThroughSeq = 0 } = chunk
    const coveredSeq = Math.max(
      snapshotSeq ?? 0,
      coveredThroughSeq,
      session.unwrittenOutput.settledSeq
    )
    const rawLength = chunk.rawLength ?? data.length
    if (seq === undefined || coveredSeq <= seq - rawLength) {
      return { data, delivered: chunk }
    }
    if (coveredSeq >= seq) {
      return { data: '', delivered: chunk }
    }
    const { isRemote } = session.unwrittenOutput
    const raw = unstrippedData ?? data
    if (raw.length !== rawLength || (unstrippedData !== undefined && !isRemote)) {
      return null
    }
    const rest = sliceFromCharacter(raw, coveredSeq - (seq - rawLength))
    if (rest === raw || !isRemote) {
      return { data: rest === raw ? data : rest, delivered: chunk }
    }
    const cleanData = createAgentStatusOscProcessor()(rest).cleanData
    return {
      data: cleanData,
      delivered: {
        data: cleanData,
        seq,
        rawLength: rest.length,
        unstrippedData: rest,
        isCut: true
      }
    }
  }

  // Why: same slicing as session.getChunkAfterSnapshot but for post-restore live chunks, which main's ACK backlog can still deliver at/before the snapshot seq (and can trim seq ranges silently).
  session.reconcileChunkAgainstRestoredSnapshot = function (
    data: string,
    meta: PtyDataMeta | undefined
  ): RestoredSnapshotReconciliation {
    return session.restoredSnapshot.reconcile(
      session.transport.getPtyId(),
      data,
      meta,
      (snapshotSeq) => session.settleCoveredOutput(snapshotSeq, { hasColors: true }),
      (snapshotSeq) => session.getChunkAfterSnapshot({ data, ...meta }, snapshotSeq)
    )
  }
}
