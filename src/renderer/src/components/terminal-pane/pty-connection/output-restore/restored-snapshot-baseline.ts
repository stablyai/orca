import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'

export type RestoredSnapshotReconciliation =
  | { action: 'write'; data: string; meta: PtyDataMeta | undefined }
  | { action: 'drop-duplicate' }
  | { action: 'force-fresh-restore' }

type Baseline = {
  ptyId: string
  seq: number
  expectedStartSeq: number
  // In-order once-only delivery limits backlog dedup to (pending window start, snapshot seq].
  deliveryWindowStartSeq: number | null
}

/**
 * The last snapshot painted into this pane, so live chunks main still delivers from its ACK backlog
 * are neither repeated nor, when a pending-cap trim lost some, silently skipped.
 */
export class RestoredSnapshotBaseline {
  private baseline: Baseline | null = null
  // The end of an image the host pushed, until the next output comes.
  private pushedImage: { ptyId: string; seq: number } | null = null
  // The unfinished escape that image ends in; older hosts push it without one.
  private pushedImageEscape: { seq: number; tail: string; isRestored: boolean } | null = null

  set(
    ptyId: string,
    snapshot: { seq?: number; pendingDeliveryStartSeq?: number },
    paintsContent: boolean
  ): void {
    this.baseline = null
    if (!paintsContent || (snapshot.seq ?? 0) < (this.pushedImage?.seq ?? 0)) {
      this.pushedImage = null
    }
    if (typeof snapshot.seq !== 'number') {
      return
    }
    // Only painted cell content can back a seq baseline that permanently suppresses redelivery; blank images cannot (STA-5179).
    if (snapshot.seq > 0 && !paintsContent) {
      return
    }
    const deliveryWindowStartSeq =
      typeof snapshot.pendingDeliveryStartSeq === 'number'
        ? Math.min(snapshot.pendingDeliveryStartSeq, snapshot.seq)
        : null
    // An empty pending backlog cannot redeliver earlier seqs; arming a baseline would drop new output from restarted/foreign counters.
    if (deliveryWindowStartSeq !== null && deliveryWindowStartSeq >= snapshot.seq) {
      return
    }
    this.baseline = {
      ptyId,
      seq: snapshot.seq,
      expectedStartSeq: snapshot.seq,
      deliveryWindowStartSeq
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
  }

  belongsTo(ptyId: string): boolean {
    return this.baseline?.ptyId === ptyId || this.pushedImage?.ptyId === ptyId
  }

  covers(ptyId: string, seq: number): boolean {
    return this.baseline !== null && this.baseline.ptyId === ptyId && seq <= this.baseline.seq
  }

  /** Output up to `seq` reached xterm another way, so the next live chunk is not misread as following a gap. */
  advanceTo(seq: number): void {
    if (this.baseline) {
      this.baseline.expectedStartSeq = Math.max(this.baseline.expectedStartSeq, seq)
    }
  }

  /** An image that the host pushed shows everything up to `seq`, or nothing without one; output goes on from there. */
  continueAtPushedImage(ptyId: string | null, seq: number | undefined, escapeTail: string): void {
    this.pushedImage = ptyId === null || seq === undefined ? null : { ptyId, seq }
    this.pushedImageEscape = this.pushedImage && {
      seq: this.pushedImage.seq,
      tail: escapeTail,
      isRestored: escapeTail !== ''
    }
    if (seq !== undefined && this.baseline?.ptyId === ptyId) {
      this.advanceTo(seq)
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

  /** The unfinished escape that came with the pushed image that ends at `seq`. */
  pushedEscapeTailAt(seq: number): string {
    return this.pushedImageEscape?.seq === seq ? this.pushedImageEscape.tail : ''
  }

  /** Older hosts can send a block across their own image: where that image ends inside the first output after it. */
  takePushedImageEndInside(
    ptyId: string | null,
    data: string,
    meta: PtyDataMeta | undefined
  ): number | undefined {
    const image = this.pushedImage
    if (image === null || typeof meta?.seq !== 'number') {
      return undefined
    }
    this.pushedImage = null
    const startSeq = meta.seq - (meta.rawLength ?? data.length)
    return image.ptyId === ptyId && startSeq < image.seq && image.seq < meta.seq
      ? image.seq
      : undefined
  }

  /** Same slicing as getChunkDataAfterSnapshot, for live chunks that arrive after the restore. */
  reconcile(
    ptyId: string | null,
    data: string,
    meta: PtyDataMeta | undefined,
    answerCoveredQueries: (snapshotSeq: number) => void
  ): RestoredSnapshotReconciliation {
    const { baseline } = this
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
    if (baseline.deliveryWindowStartSeq !== null && meta.seq <= baseline.deliveryWindowStartSeq) {
      // Why: all still-deliverable bytes started after this seq and delivery is in-order, so this can't be a backlog dup — it's a new seq domain; retire the baseline and write.
      this.clear()
      return { action: 'write', data, meta }
    }
    const rawLength = meta.rawLength ?? data.length
    const startSeq = meta.seq - rawLength
    const { expectedStartSeq } = baseline
    this.advanceTo(meta.seq)
    if (startSeq > expectedStartSeq) {
      // Why: the chunk starts past the continuity point — bytes between were dropped (pending-cap trim); only a fresh snapshot heals the gap.
      return { action: 'force-fresh-restore' }
    }
    if (meta.seq <= baseline.seq) {
      answerCoveredQueries(baseline.seq)
      return { action: 'drop-duplicate' }
    }
    if (startSeq >= baseline.seq) {
      return { action: 'write', data, meta }
    }
    if (rawLength !== data.length) {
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
}
