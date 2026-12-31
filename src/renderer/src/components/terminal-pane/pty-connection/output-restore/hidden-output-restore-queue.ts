import { HIDDEN_OUTPUT_RESTORE_PENDING_CHARS } from './hidden-output-restore-limits'
import type { PendingHiddenOutputRestoreChunk } from './pending-hidden-output-restore-chunk'

/** Live output held back while a restore repaints the pane, bounded by a character cap. */
export class HiddenOutputRestoreQueue {
  private queued: PendingHiddenOutputRestoreChunk[] = []
  private chars = 0
  private overflow = false

  get chunks(): readonly PendingHiddenOutputRestoreChunk[] {
    return this.queued
  }

  /** The cap was hit: the next drain discards the queue, so nothing more is worth holding. */
  get overflowed(): boolean {
    return this.overflow
  }

  /** Output is waiting, or was lost to the cap. */
  get blocksOutput(): boolean {
    return this.chars > 0 || this.overflow
  }

  /** False when the chunk would pass the cap; the caller then overflows the queue. */
  push(chunk: PendingHiddenOutputRestoreChunk): boolean {
    if (this.chars + chunk.data.length > HIDDEN_OUTPUT_RESTORE_PENDING_CHARS) {
      return false
    }
    this.queued.push(chunk)
    this.chars += chunk.data.length
    return true
  }

  /** Output without text only keeps the place of what follows it, so nothing waits for it. */
  pushStatusPart(seq: number, rawLength: number): void {
    const last = this.queued.at(-1)
    if (last?.data === '' && last.seq === seq - rawLength) {
      last.seq = seq
      last.rawLength = (last.rawLength ?? 0) + rawLength
    } else {
      this.queued.push({ data: '', seq, rawLength })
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
  }

  takeAll(): PendingHiddenOutputRestoreChunk[] {
    const chunks = this.queued
    this.queued = []
    this.chars = 0
    return chunks
  }

  /** Marks the queue overflowed and hands back what it held. */
  takeAllAsOverflow(): PendingHiddenOutputRestoreChunk[] {
    this.overflow = true
    return this.takeAll()
  }

  takeOverflow(): boolean {
    const overflowed = this.overflow
    this.overflow = false
    return overflowed
  }

  clear(): void {
    this.takeAll()
    this.overflow = false
  }
}
