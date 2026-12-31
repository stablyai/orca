import { terminalWaitBlockedSentinelRe } from '../../../agent-state-rules/blocked-text-layer'

let ringSentinelFullScanCount = 0

export function incrementTerminalTailSentinelFullScanCount(): void {
  ringSentinelFullScanCount += 1
}

export function getTerminalTailSentinelFullScanCount(): number {
  return ringSentinelFullScanCount
}

/**
 * Incremental monotonic-sequence sentinel index owned by a TerminalLineRing.
 * Avoids scanning 2,000 retained lines per tick and avoids per-chunk WeakMap/array churn.
 */
export class TerminalRingSentinelIndex {
  private sentinelRe: RegExp | null = null
  private seqs: number[] = []
  private head = 0
  /** Lines before this sequence are tested. Most lines of a flood scroll away before anyone asks. */
  private scannedTo = 0

  reset(activeRe: RegExp | null = null): void {
    this.seqs.length = 0
    this.head = 0
    this.scannedTo = 0
    this.sentinelRe = activeRe
  }

  invalidate(): void {
    this.sentinelRe = null
  }

  /** The first lines of an empty ring need no full scan: the next read tests them. */
  beginEmptyRing(): void {
    this.reset(terminalWaitBlockedSentinelRe())
  }

  pruneBefore(baseSeq: number): void {
    if (this.sentinelRe === null) {
      return
    }
    const seqs = this.seqs
    let head = this.head
    const len = seqs.length
    while (head < len && seqs[head]! < baseSeq) {
      head += 1
    }
    if (head === len) {
      seqs.length = 0
      this.head = 0
    } else if (head >= 64 && head * 2 >= len) {
      this.seqs = seqs.slice(head)
      this.head = 0
    } else {
      this.head = head
    }
  }

  truncateFrom(cutoffSeq: number): void {
    if (this.sentinelRe === null) {
      return
    }
    this.scannedTo = Math.min(this.scannedTo, cutoffSeq)
    while (this.seqs.length > this.head && this.seqs.at(-1)! >= cutoffSeq) {
      this.seqs.pop()
    }
  }

  clone(): TerminalRingSentinelIndex {
    const copy = new TerminalRingSentinelIndex()
    copy.sentinelRe = this.sentinelRe
    copy.scannedTo = this.scannedTo
    copy.seqs = this.head > 0 ? this.seqs.slice(this.head) : this.seqs.slice()
    return copy
  }

  hasMatch(length: number, baseSeq: number, lineAt: (index: number) => string): boolean {
    if (length === 0) {
      return false
    }
    this.ensureFresh(length, baseSeq, lineAt)
    return this.seqs.length > this.head
  }

  matchIndices(length: number, baseSeq: number, lineAt: (index: number) => string): number[] {
    if (length === 0) {
      return []
    }
    this.ensureFresh(length, baseSeq, lineAt)
    const result: number[] = []
    for (let i = this.head; i < this.seqs.length; i += 1) {
      result.push(this.seqs[i]! - baseSeq)
    }
    return result
  }

  private ensureFresh(length: number, baseSeq: number, lineAt: (index: number) => string): void {
    const active = terminalWaitBlockedSentinelRe()
    if (this.sentinelRe !== active) {
      ringSentinelFullScanCount += 1
      this.reset(active)
    }
    for (let i = Math.max(0, this.scannedTo - baseSeq); i < length; i += 1) {
      if (active.test(lineAt(i))) {
        this.seqs.push(baseSeq + i)
      }
    }
    this.scannedTo = baseSeq + length
  }
}
