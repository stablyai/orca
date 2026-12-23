import type { AgentStatusChange } from '../contracts/agent-status-contract'

const MAX_BATCHES = 64
type PaneChanges = { dirty: Set<string>; appended: Set<string> }

// A union of dirty keys alone loses Map iteration order after a skipped delete and reinsert.
export class AgentPaneChangeJournal {
  private readonly batches: PaneChanges[] = []
  private revision = 0

  cursor(): number {
    return this.revision
  }

  publish(
    dirty: Set<string>,
    changes: readonly AgentStatusChange[],
    moved: ReadonlySet<string>,
    reset: boolean
  ): void {
    if (reset || dirty.size > 4096) {
      this.revision++
      this.batches.length = 0
      return
    }
    if (!dirty.size) {
      return
    }
    const appended = new Set<string>()
    for (const { paneKey, previous, current } of changes) {
      if (current && (!previous || moved.has(paneKey))) {
        appended.add(paneKey)
      }
    }
    this.revision++
    this.batches.push({ dirty, appended })
    if (this.batches.length > MAX_BATCHES) {
      this.batches.shift()
    }
  }

  since(cursor: number): PaneChanges | null {
    const offset = this.batches.length - (this.revision - cursor)
    if (offset < 0 || cursor > this.revision) {
      return null
    }
    const dirty = new Set<string>()
    const appended = new Set<string>()
    for (let i = offset; i < this.batches.length; i++) {
      for (const key of this.batches[i].dirty) {
        dirty.add(key)
      }
      for (const key of this.batches[i].appended) {
        appended.delete(key)
        appended.add(key)
      }
    }
    return { dirty, appended }
  }
}
