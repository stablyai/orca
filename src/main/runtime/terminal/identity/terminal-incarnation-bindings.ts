import type { PtyIncarnationHandleRecord } from './terminal-handle-records'
import { OrderedTerminalCandidates } from './ordered-terminal-candidates'
type MutableIncarnation = {
  -readonly [K in keyof PtyIncarnationHandleRecord]: PtyIncarnationHandleRecord[K]
}

/** Ordered incarnation aliases and their canonical mutable records share one lifetime. */
export class TerminalIncarnationBindings {
  readonly records = new Map<string, MutableIncarnation>()
  private readonly candidates = new OrderedTerminalCandidates()
  private readonly ownedIncarnations = new WeakMap<PtyIncarnationHandleRecord, string>()
  constructor(private readonly changed: (id?: string | null) => void) {}
  setIncarnation(id: string, input: PtyIncarnationHandleRecord): void {
    const previous = this.records.get(id)
    const owned = { ...input }
    this.ownedIncarnations.set(owned, id)
    this.records.set(id, owned)
    this.candidates.set(id, owned.handle)
    if (
      !previous ||
      previous.handle !== owned.handle ||
      previous.incarnationId !== owned.incarnationId ||
      previous.leafKey !== owned.leafKey
    ) {
      this.changed(id)
    }
  }
  setIncarnationLeaf(record: PtyIncarnationHandleRecord, leafKey: string): void {
    const id = this.ownedIncarnations.get(record)
    if (id !== undefined && record.leafKey !== leafKey) {
      const owned: MutableIncarnation = record
      owned.leafKey = leafKey
      this.changed(id)
    }
  }
  setIncarnationProcess(record: PtyIncarnationHandleRecord, incarnationId: string | null): void {
    if (this.ownedIncarnations.has(record) && record.incarnationId !== incarnationId) {
      const owned: MutableIncarnation = record
      owned.incarnationId = incarnationId
      this.changed()
    }
  }
  removeIncarnation(id: string): boolean {
    this.candidates.delete(id)
    const removed = this.records.delete(id)
    if (removed) {
      this.changed(id)
    }
    return removed
  }
  clearIncarnations(): void {
    this.candidates.clear()
    if (this.records.size > 0) {
      this.records.clear()
      this.changed(null)
    }
  }
  firstIncarnationPtyId(handle: string): string | undefined {
    return this.candidates.first(handle)
  }
}
