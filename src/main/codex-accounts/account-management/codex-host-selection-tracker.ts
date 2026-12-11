import { normalizeCodexRuntimeSelection } from './runtime-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

export type SelectionCommitted = () => boolean

/** Tracks host Codex selection changes and notifies listeners once a mutation settles. */
export class CodexHostSelectionTracker {
  private readonly listeners = new Set<(committed: SelectionCommitted) => void>()
  private pending = false
  private revision = 0
  private recheckOwed = false

  constructor(private readonly getSettings: () => GlobalSettings) {}

  onSelectionApplied(listener: (committed: SelectionCommitted) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async track<T>(change: () => Promise<T>): Promise<T> {
    const before = normalizeCodexRuntimeSelection(this.getSettings()).host
    this.pending = true
    try {
      return await change()
    } finally {
      const moved = normalizeCodexRuntimeSelection(this.getSettings()).host !== before
      this.settled(moved ? 'moved' : 'unchanged')
    }
  }

  private settled(outcome: 'moved' | 'unchanged'): void {
    this.pending = false
    if (outcome === 'moved') {
      this.revision += 1
    } else if (!this.recheckOwed) {
      return
    }
    this.recheckOwed = false
    const revision = this.revision
    const committed: SelectionCommitted = () => {
      if (this.pending) {
        this.recheckOwed = true
        return false
      }
      return this.revision === revision
    }
    for (const listener of this.listeners) {
      try {
        listener(committed)
      } catch (error) {
        console.warn('[codex-accounts] A selection listener failed:', error)
      }
    }
  }
}
