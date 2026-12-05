import type { PendingOutputRecord, TakePendingOutputResult } from '../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'

const PENDING_OUTPUT_MAX_BYTES = 2 * 1024 * 1024

export class SessionPendingOutputBuffer {
  records: PendingOutputRecord[] = []
  bytes = 0
  overflowed = false
  seq = 0

  hydrate(state: {
    pendingOutputRecords: readonly PendingOutputRecord[]
    pendingOutputSeq: number
    pendingOutputOverflowed: boolean
  }): void {
    this.records = state.pendingOutputRecords.slice()
    this.bytes = 0
    for (const r of this.records) {
      this.bytes += r.kind === 'output' ? r.data.length : 8
    }
    this.seq = state.pendingOutputSeq
    this.overflowed = state.pendingOutputOverflowed
  }

  record(entry: PendingOutputRecord): void {
    if (this.overflowed) {
      return
    }
    const size = entry.kind === 'output' ? entry.data.length : 8
    if (this.bytes + size > PENDING_OUTPUT_MAX_BYTES) {
      this.records = []
      this.bytes = 0
      this.overflowed = true
      return
    }
    const last = this.records.at(-1)
    if (entry.kind === 'output' && last?.kind === 'output' && last.data.length < 64 * 1024) {
      last.data += entry.data
    } else {
      this.records.push(entry)
    }
    this.bytes += size
  }

  take(
    includeSnapshot: boolean,
    releasedHeldBytes: string,
    takeSnapshot: () => TerminalSnapshot | null
  ): TakePendingOutputResult {
    const snapshot = includeSnapshot ? takeSnapshot() : null
    const records = this.records
    const overflowed = this.overflowed
    this.records = []
    this.bytes = 0
    this.overflowed = false
    if (includeSnapshot || records.length > 0 || overflowed) {
      this.seq += 1
    }
    return {
      records: includeSnapshot
        ? releasedHeldBytes
          ? [{ kind: 'output', data: releasedHeldBytes }]
          : []
        : records,
      ...(includeSnapshot ? { drainedRecords: records } : {}),
      seq: this.seq,
      overflowed,
      snapshot
    }
  }

  clear(): void {
    this.records = []
    this.bytes = 0
    this.overflowed = false
  }
}
