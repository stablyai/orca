import { deliverTerminalDataWithDeferredCredit } from '@/lib/pane-manager/terminal-output/terminal-delivery-credit'
import { waitForTerminalReplayWritesParsed } from '@/lib/pane-manager/terminal-replay/replay-guard'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { enforceTerminalCurrentScrollIntent } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'
import {
  DeferredReattachLiveDataQueue,
  type DeferredReattachLiveDataChunk
} from './deferred-reattach-live-data-queue'
import { shouldWritePtyOutputForeground } from './foreground-output-visibility'
import { paneShowsPty } from '../lifecycle/pane-shows-pty'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

const MAX_CHARS_FLUSHED_AT_ONCE = 512 * 1024

type ReattachLiveDataDeferralSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    | 'transportStreamGeneration'
    | 'dataCallback'
    | 'handledExitPtyId'
    | 'answerArrivedCoveredQueries'
    | 'getLastCopyAfterSnapshot'
    | 'writePtyOutputToXterm'
    | 'hiddenRestore'
    | 'queueLiveChunkDuringRestore'
    | 'admitStreamBytes'
    | 'restoredSnapshot'
    | 'hiddenRestoreQueue'
    | 'markHiddenOutputRestoreAfterGap'
    | 'writeAbandonedRestoreGap'
  >

/** Holds live output back while reattaches paint; the last one to finish delivers it after the replay. */
export class ReattachLiveDataDeferral {
  private queue: DeferredReattachLiveDataQueue | null = null
  private unfinished = 0
  private owners = new Map<number, { failed: boolean }>()

  constructor(private readonly session: ReattachLiveDataDeferralSession) {}

  get active(): boolean {
    return this.queue !== null
  }

  begin(ownerGeneration: number): void {
    this.unfinished += 1
    if (this.unfinished === 1) {
      this.queue = new DeferredReattachLiveDataQueue()
      this.owners = new Map()
    }
    if (!this.owners.has(ownerGeneration)) {
      this.owners.set(ownerGeneration, { failed: false })
    }
  }

  /** Whether this call began a deferral, which then needs its own `finish`. */
  beginIfUnowned(ownerGeneration: number): boolean {
    if (this.owners.has(ownerGeneration)) {
      return false
    }
    this.begin(ownerGeneration)
    return true
  }

  defer(chunk: DeferredReattachLiveDataChunk): void {
    this.queue?.enqueue(chunk)
  }

  /** Output held elsewhere that arrived before everything held here. */
  deferFirst(chunks: DeferredReattachLiveDataChunk[]): void {
    this.queue?.putFirst(chunks)
  }

  setCovered(seq: number | undefined, image: number): void {
    this.queue?.setCovered(seq, image)
  }

  finish(accepted: boolean, ownerGeneration: number): void {
    if (this.unfinished <= 0) {
      return
    }
    const owner = this.owners.get(ownerGeneration)
    if (!accepted && owner) {
      owner.failed = true
    }
    this.unfinished -= 1
    if (this.unfinished > 0) {
      return
    }
    const { queue, owners } = this
    this.queue = null
    this.owners = new Map()
    if (this.session.disposed) {
      queue?.discard()
      return
    }
    const currentFailed = owners.get(this.session.transportStreamGeneration)?.failed === true
    const lostOldest = queue?.lostOldest === true
    const chunks = queue?.takeAll() ?? []
    if (lostOldest && !currentFailed && chunks[0]) {
      this.repaintLostOutputBefore(chunks[0])
    }
    this.deliver(chunks, currentFailed)
  }

  dispose(): void {
    const { queue } = this
    this.queue = null
    queue?.discard()
    this.unfinished = 0
    this.owners = new Map()
  }

  /** The held output waits for an image that shows what was dropped before it, unless the pane shows it already. */
  private repaintLostOutputBefore(oldest: DeferredReattachLiveDataChunk): void {
    const { session } = this
    const { meta, ptyId, streamGeneration } = oldest
    if (
      meta?.seq === undefined ||
      !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
    ) {
      return
    }
    const lostThrough = meta.seq - (meta.rawLength ?? oldest.data.length)
    if ((meta.coveredThroughSeq ?? 0) < lostThrough) {
      session.markHiddenOutputRestoreAfterGap(ptyId, streamGeneration)
      if (!session.hiddenRestore.needed && session.hiddenRestore.inFlight === null) {
        return
      }
      session.hiddenRestoreQueue.noteLostOutput(lostThrough, oldest.imagesBefore)
    }
    oldest.meta = { ...meta, droppedOutput: undefined }
  }

  // Why: paint the authoritative replay first, then admit deferred live chunks so the replay clear can't erase newer output.
  private deliver(chunks: DeferredReattachLiveDataChunk[], currentFailed: boolean): void {
    const { session } = this
    const ptyId = session.transport.getPtyId()
    const streamGeneration = session.transportStreamGeneration
    let delivered = false
    for (const chunk of chunks) {
      if (
        currentFailed ||
        !paneShowsPty(session, chunk.ptyId) ||
        chunk.streamGeneration !== streamGeneration
      ) {
        chunk.ackCredit?.()
        continue
      }
      const write = (): void =>
        // Of an ended PTY only the last lines are due, not what a live delivery sets off.
        chunk.observed || ptyId === null
          ? this.show(chunk)
          : session.dataCallback(chunk.data, chunk.meta, chunk.streamGeneration)
      if (chunk.ackCredit) {
        deliverTerminalDataWithDeferredCredit(chunk.ackCredit, write)
      } else {
        write()
      }
      delivered = true
    }
    if (delivered) {
      this.followScrollIntentOnceParsed(ptyId, streamGeneration)
    }
  }

  private show({ data, meta, ptyId }: DeferredReattachLiveDataChunk): void {
    const { session } = this
    const coveredThroughSeq =
      meta?.coveredThroughSeq ??
      session.restoredSnapshot.takePushedImageEndInside(ptyId, data, meta)?.seq
    const held = { data, ...meta, coveredThroughSeq }
    session.answerArrivedCoveredQueries(held, coveredThroughSeq)
    const { data: uncovered, delivered } = session.getLastCopyAfterSnapshot(held, undefined)
    if (!uncovered) {
      return
    }
    const { data: _data, ...cut } = delivered
    const shown =
      uncovered === data
        ? meta
        : delivered === held
          ? { seq: meta?.seq, rawLength: uncovered.length }
          : cut
    const { hiddenRestore } = session
    // After the PTY ended no repaint comes that this could wait for.
    const awaitsRepaint =
      session.transport.getPtyId() !== null &&
      ptyId === hiddenRestore.ptyId &&
      (hiddenRestore.needed || hiddenRestore.inFlight !== null)
    if (awaitsRepaint) {
      session.queueLiveChunkDuringRestore(uncovered, shown)
      return
    }
    const startSeq = (meta?.seq ?? 0) - (meta?.rawLength ?? data.length)
    if (
      session.transport.getPtyId() === null &&
      meta?.droppedOutput === true &&
      (coveredThroughSeq ?? 0) < startSeq
    ) {
      // No repaint comes for what was dropped, and the image can end in an escape whose end went with it.
      session.writeAbandonedRestoreGap()
    }
    const admitted = session.admitStreamBytes(
      uncovered,
      { data: uncovered, ...shown },
      { repairsOwnSkips: true }
    )
    if (admitted) {
      session.writePtyOutputToXterm(admitted, true)
    }
    if (meta?.seq !== undefined) {
      session.restoredSnapshot.advanceTo(meta.seq)
    }
  }

  // Why: replay restores the viewport before these newer bytes parse; settle the deferred slice, then apply the latest user intent.
  private followScrollIntentOnceParsed(ptyId: string | null, streamGeneration: number): void {
    const { session } = this
    const { terminal } = session.pane
    flushTerminalOutput(terminal, { maxChars: MAX_CHARS_FLUSHED_AT_ONCE })
    void waitForTerminalReplayWritesParsed(terminal).then(() => {
      if (
        session.disposed ||
        !session.deps.isVisibleRef.current ||
        session.transport.getPtyId() !== ptyId ||
        session.transportStreamGeneration !== streamGeneration
      ) {
        return
      }
      enforceTerminalCurrentScrollIntent(terminal)
    })
  }
}
