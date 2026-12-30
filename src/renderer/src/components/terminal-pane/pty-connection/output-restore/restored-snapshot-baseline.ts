import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'

export type RestoredSnapshotReconciliation =
  | { action: 'write'; data: string; meta: PtyDataMeta | undefined }
  | { action: 'drop-duplicate' }
  // With `gapEndSeq` the output waits for that snapshot, which must reach the start of the output.
  | { action: 'force-fresh-restore'; gapEndSeq?: number }

type Baseline = {
  ptyId: string
  seq: number
  expectedStartSeq: number
  // Main had already sent everything up to here; only pieces still on their way end at or before it.
  sentThroughSeq: number | null
  nothingPending: boolean
}

/**
 * The last snapshot painted into this pane, so live chunks main still delivers from its ACK backlog
 * are neither repeated nor, when a pending-cap trim lost some, silently skipped.
 */
export class RestoredSnapshotBaseline {
  private baseline: Baseline | null = null
  // The end of an image the host pushed, until the next output comes.
  private pushedImage: { ptyId: string; seq: number } | null = null
  // Output from before this has arrived, so output that starts there belongs to a restarted stream.
  private pushedImageFollowsSeq = 0
  // The unfinished escape that image ends in; older hosts push it without one.
  private pushedImageEscape: { seq: number; isRestored: boolean } | null = null
  private pushedImageHidesEscape = false
  private lastArrival: { ptyId: string; seq: number } | null = null
  private wentBackSinceAsk = false
  private arrivedBeforeAsk = true

  /** Call before requesting a snapshot: a stream that restarts before the answer outdates its numbering. */
  noteAsked(ptyId: string): void {
    this.wentBackSinceAsk = false
    this.arrivedBeforeAsk = this.lastArrival?.ptyId === ptyId
  }

  set(
    ptyId: string,
    snapshot: { seq?: number; pendingDeliveryStartSeq?: number },
    paintsContent: boolean
  ): void {
    this.baseline = null
    this.pushedImageHidesEscape = false
    if (!paintsContent || (snapshot.seq ?? 0) < (this.pushedImage?.seq ?? 0)) {
      this.pushedImage = null
    }
    if (typeof snapshot.seq !== 'number' || this.wentBackSinceAsk) {
      return
    }
    // Only painted cell content can back a seq baseline that permanently suppresses redelivery; blank images cannot (STA-5179).
    if (snapshot.seq > 0 && !paintsContent) {
      return
    }
    const sentThroughSeq =
      typeof snapshot.pendingDeliveryStartSeq === 'number'
        ? Math.min(snapshot.pendingDeliveryStartSeq, snapshot.seq)
        : null
    this.baseline = {
      ptyId,
      seq: snapshot.seq,
      expectedStartSeq: snapshot.seq,
      sentThroughSeq,
      nothingPending: sentThroughSeq === snapshot.seq
    }
  }

  /** The host answered without an image, so the pane still shows what it did before. */
  retireBaseline(): void {
    this.baseline = null
  }

  clear(): void {
    this.baseline = null
    this.pushedImage = null
    this.pushedImageEscape = null
    this.pushedImageHidesEscape = false
    this.pushedImageFollowsSeq = 0
  }

  belongsTo(ptyId: string): boolean {
    return this.baseline?.ptyId === ptyId || this.pushedImage?.ptyId === ptyId
  }

  covers(ptyId: string, seq: number): boolean {
    const { baseline } = this
    return (
      baseline !== null &&
      !baseline.nothingPending &&
      baseline.ptyId === ptyId &&
      seq <= baseline.seq
    )
  }

  /** Output up to `seq` reached xterm another way, so the next live chunk is not misread as following a gap. */
  advanceTo(seq: number): void {
    if (this.baseline) {
      this.baseline.expectedStartSeq = Math.max(this.baseline.expectedStartSeq, seq)
    }
  }

  /**
   * An image that the host pushed shows everything up to `seq`, or nothing without one; output goes on from there.
   * @param escapeTail the unfinished escape it ends in; undefined when an older host does not tell
   */
  continueAtPushedImage(
    ptyId: string | null,
    seq: number | undefined,
    escapeTail: string | undefined
  ): void {
    this.pushedImage = ptyId === null || seq === undefined ? null : { ptyId, seq }
    this.pushedImageEscape = this.pushedImage && {
      seq: this.pushedImage.seq,
      isRestored: escapeTail !== undefined
    }
    const { lastArrival } = this
    // Output past the image can only be from before a restart, or still waits for the image.
    this.pushedImageFollowsSeq =
      seq !== undefined && lastArrival?.ptyId === ptyId && lastArrival.seq <= seq
        ? lastArrival.seq
        : 0
    this.pushedImageHidesEscape = escapeTail === undefined && seq !== undefined
    if (seq !== undefined && this.baseline?.ptyId === ptyId) {
      if (seq < this.baseline.seq) {
        // The pane no longer shows the newer snapshot, so what that one covers is written again.
        this.baseline = null
      }
      this.advanceTo(seq)
    }
  }

  /** Output that starts at `startSeq` arrived, and the pushed image that ends at `imageSeq` shows its start. */
  noteCoveredArrival(ptyId: string | null, startSeq: number, imageSeq: number): void {
    const isAfterGap = this.lastArrival !== null && startSeq > this.lastArrival.seq
    if (ptyId !== null && !(isAfterGap && this.pushedImageHidesEscape)) {
      this.lastArrival = { ptyId, seq: imageSeq }
    }
  }

  /** Once: whether the pushed image that ends at `seq` came without an escape tail. */
  takeOmittedEscapeTailAt(seq: number): boolean {
    const escape = this.pushedImageEscape
    if (escape?.seq !== seq || escape.isRestored) {
      return false
    }
    escape.isRestored = true
    return true
  }

  /** Whether nothing is missing between the last pushed image and output that starts at `startSeq`. */
  pushedImageReaches(startSeq: number): boolean {
    return this.pushedImageEscape !== null && startSeq <= this.pushedImageEscape.seq
  }

  /**
   * Older hosts can send a block across their own image: where that image ends inside the first output after it,
   * and whether the output shows what escape the image ends in.
   */
  takePushedImageEndInside(
    ptyId: string | null,
    data: string,
    meta: PtyDataMeta | undefined
  ): { seq: number; isEscapeKnown: boolean } | undefined {
    const image = this.pushedImage
    if (image === null || typeof meta?.seq !== 'number' || meta.coveredThroughSeq !== undefined) {
      return undefined
    }
    this.pushedImage = null
    const startSeq = meta.seq - (meta.rawLength ?? data.length)
    if (
      image.ptyId !== ptyId ||
      this.pushedImageFollowsSeq > startSeq ||
      startSeq >= image.seq ||
      image.seq >= meta.seq
    ) {
      return undefined
    }
    this.pushedImageHidesEscape = false
    const isEscapeKnown =
      [0, startSeq].includes(this.pushedImageFollowsSeq) ||
      this.pushedImageEscape?.isRestored === true
    return { seq: image.seq, isEscapeKnown }
  }

  /** Same slicing as getChunkDataAfterSnapshot, for live chunks that arrive after the restore. */
  reconcile(
    ptyId: string | null,
    data: string,
    meta: PtyDataMeta | undefined,
    answerCoveredQueries: (snapshotSeq: number) => void
  ): RestoredSnapshotReconciliation {
    const { baseline } = this
    const arrivedThroughSeq = this.noteArrival(ptyId, meta)
    if (this.pushedImageHidesEscape && typeof meta?.seq === 'number') {
      this.pushedImageHidesEscape = false
      const startSeq = meta.seq - (meta.rawLength ?? data.length)
      if (arrivedThroughSeq !== null && startSeq > arrivedThroughSeq) {
        // Output that skips some can start anywhere inside an escape: only a newer image shows it right.
        return { action: 'force-fresh-restore', gapEndSeq: startSeq }
      }
    }
    if (baseline === null) {
      return { action: 'write', data, meta }
    }
    if (ptyId !== baseline.ptyId) {
      this.clear()
      return { action: 'write', data, meta }
    }
    if (typeof meta?.seq !== 'number') {
      // Why: seq-less chunks (no runtime metering) can't be reconciled; pass them through.
      return { action: 'write', data, meta }
    }
    const rawLength = meta.rawLength ?? data.length
    const startSeq = meta.seq - rawLength
    const { sentThroughSeq, nothingPending } = baseline
    if (nothingPending && startSeq >= baseline.seq) {
      // The snapshot's numbering may be foreign to the live stream, so its end proves no gap.
      this.retireBaseline()
      return { action: 'write', data, meta }
    }
    if (sentThroughSeq !== null && (nothingPending || meta.seq <= sentThroughSeq)) {
      // The snapshot answer can overtake output sent before it; delivery is in order, so only a new stream goes back.
      // Without output from before the request, a restart since then can't be ruled out.
      if (!this.arrivedBeforeAsk || arrivedThroughSeq === null || startSeq < arrivedThroughSeq) {
        this.clear()
        return { action: 'write', data, meta }
      }
      if (startSeq !== arrivedThroughSeq) {
        // Neither provably late nor provably new: a newer snapshot shows it, and decides about what follows.
        this.clear()
        return { action: 'force-fresh-restore' }
      }
    }
    const { expectedStartSeq } = baseline
    this.advanceTo(meta.seq)
    if (startSeq > expectedStartSeq) {
      // Why: the chunk starts past the continuity point — bytes between were dropped (pending-cap trim); only a fresh snapshot heals the gap.
      return { action: 'force-fresh-restore', gapEndSeq: startSeq }
    }
    if (meta.seq <= baseline.seq) {
      answerCoveredQueries(baseline.seq)
      return { action: 'drop-duplicate' }
    }
    if (startSeq >= baseline.seq) {
      return { action: 'write', data, meta }
    }
    if (rawLength !== data.length || meta.unstrippedData !== undefined) {
      // Why: renderer-only OSC stripping makes raw seq offsets unmappable onto cleaned text; refetch instead of risking duplicate output.
      return { action: 'force-fresh-restore' }
    }
    const sliced = data.slice(baseline.seq - startSeq)
    answerCoveredQueries(baseline.seq)
    return {
      action: 'write',
      data: sliced,
      // Why: keep seq metadata consistent with the sliced payload so a later queue drain slices against accurate offsets.
      meta: { ...meta, rawLength: sliced.length }
    }
  }

  /** Returns how far this PTY's output had arrived before this chunk; null when unknown. */
  private noteArrival(ptyId: string | null, meta: PtyDataMeta | undefined): number | null {
    const previous = this.lastArrival?.ptyId === ptyId ? this.lastArrival.seq : null
    if (ptyId !== null && typeof meta?.seq === 'number') {
      if (meta.seq - (meta.rawLength ?? 0) < this.pushedImageFollowsSeq) {
        this.pushedImage = null
        this.pushedImageEscape = null
        this.pushedImageFollowsSeq = 0
      } else if (this.pushedImageEscape !== null) {
        this.pushedImageFollowsSeq = meta.seq
      }
      if (previous !== null && meta.seq - (meta.rawLength ?? 0) < previous) {
        this.wentBackSinceAsk = true
      }
      this.lastArrival = { ptyId, seq: meta.seq }
    }
    return previous
  }
}
