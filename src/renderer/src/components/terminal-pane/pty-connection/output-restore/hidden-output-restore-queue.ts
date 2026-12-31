import { HIDDEN_OUTPUT_RESTORE_PENDING_CHARS } from './hidden-output-restore-limits'
import type { PendingHiddenOutputRestoreChunk } from './pending-hidden-output-restore-chunk'

// Making room in steps keeps a flood of tiny chunks from shifting the whole queue for each one.
const KEPT_CHARS_WHEN_FULL = HIDDEN_OUTPUT_RESTORE_PENDING_CHARS * 0.875

function heldChars({ data, unstrippedData }: PendingHiddenOutputRestoreChunk): number {
  return (unstrippedData ?? data).length
}

/** Live output held back while a restore repaints the pane, bounded by a character cap. */
export class HiddenOutputRestoreQueue {
  private queued: PendingHiddenOutputRestoreChunk[] = []
  private chars = 0
  // The newest output dropped to stay within the cap; no seq when it could not be located.
  private dropped: { seq: number | undefined; imagesBefore: number | undefined } | null = null
  private losses = 0

  /** Grows with every loss, so a caller can tell whether output still outruns its images. */
  get lossCount(): number {
    return this.losses
  }

  get chunks(): readonly PendingHiddenOutputRestoreChunk[] {
    return this.queued
  }

  /** Output was dropped to the cap that an image ending at `shownSeq` does not show. */
  lostOutputAfter(shownSeq: number | undefined): boolean {
    return (
      this.dropped !== null &&
      (this.dropped.seq === undefined || shownSeq === undefined || this.dropped.seq > shownSeq)
    )
  }

  /** Output is waiting, or was lost to the cap. */
  get blocksOutput(): boolean {
    return (
      this.dropped !== null || this.queued.some(({ data, coveredOutput }) => data || coveredOutput)
    )
  }

  /** Past the cap the oldest output goes, as the coming image most likely shows it; returns what went. */
  push(chunk: PendingHiddenOutputRestoreChunk): PendingHiddenOutputRestoreChunk[] {
    this.queued.push(chunk)
    this.chars += heldChars(chunk)
    if (this.chars <= HIDDEN_OUTPUT_RESTORE_PENDING_CHARS) {
      return []
    }
    let count = 0
    while (this.chars > KEPT_CHARS_WHEN_FULL) {
      this.chars -= heldChars(this.queued[count])
      count += 1
    }
    const dropped = this.queued.splice(0, count)
    for (const { seq, imagesBefore, coveredThroughSeq, coveredOutput } of dropped) {
      const isLost = seq === undefined ? !coveredOutput : seq > (coveredThroughSeq ?? 0)
      if (!isLost) {
        continue
      }
      this.noteLostOutput(seq, imagesBefore)
    }
    return dropped
  }

  /** Output up to `seq` is gone, here or before it was queued; only an image can show it. */
  noteLostOutput(seq: number | undefined, imagesBefore: number | undefined): void {
    this.losses += 1
    this.dropped = {
      seq: seq === undefined ? this.dropped?.seq : Math.max(seq, this.dropped?.seq ?? seq),
      imagesBefore
    }
  }

  /** The parser forgot the record it was reading: what comes next would print the rest of it as text. */
  forgetOpenStatusPart(): void {
    if (this.queued.at(-1)?.data === '') {
      this.queued.pop()
    }
  }

  /** The pane now shows image number `image`: what arrived before it, up to `seq`, must not be written over it. */
  setCovered(seq: number | undefined, image: number): void {
    for (const chunk of this.queued) {
      if ((chunk.imagesBefore ?? image) < image) {
        chunk.coveredThroughSeq = seq
      }
    }
    if ((this.dropped?.imagesBefore ?? image) < image && !this.lostOutputAfter(seq)) {
      this.dropped = null
    }
  }

  takeAll(): PendingHiddenOutputRestoreChunk[] {
    const chunks = this.queued
    this.queued = []
    this.chars = 0
    return chunks
  }

  /** The caller settled the loss: an image shows it, or a repaint is due. */
  forgetLostOutput(): void {
    this.dropped = null
  }

  clear(): void {
    this.takeAll()
    this.dropped = null
  }
}
