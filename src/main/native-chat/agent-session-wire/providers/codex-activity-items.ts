import { MAX_CODEX_ACTIVE_ITEMS } from '../../../codex/structured/journal/codex-structured-journal-limits'

export type CodexActivityItem = {
  text?: string
  compaction?: boolean
  summary?: { index: number; headline: string; complete: boolean }
  older?: CodexActivityItem
  newer?: CodexActivityItem
}

/** Only visible entries participate in the promotion order. */
export class CodexActivityItems {
  private readonly entries = new Map<string, CodexActivityItem>()
  private readonly partial = new Set<string>()
  private newest?: CodexActivityItem

  get text(): string | null {
    return this.newest?.text ?? null
  }

  get(id: string): CodexActivityItem | undefined {
    return this.entries.get(id)
  }

  delete(id: string): boolean {
    const entry = this.entries.get(id)
    if (!entry) {
      return false
    }
    if (entry.newer) {
      entry.newer.older = entry.older
    } else if (entry === this.newest) {
      this.newest = entry.older
    }
    if (entry.older) {
      entry.older.newer = entry.newer
    }
    this.partial.delete(id)
    return this.entries.delete(id)
  }

  update(id: string, entry: CodexActivityItem, text: string | null | undefined): void {
    this.delete(id)
    if (text) {
      entry.text = text
      entry.newer = undefined
      entry.older = this.newest
      if (this.newest) {
        this.newest.newer = entry
      }
      this.newest = entry
    } else if (entry.summary) {
      delete entry.text
      delete entry.newer
      delete entry.older
      this.partial.add(id)
    } else {
      return
    }
    this.entries.set(id, entry)
    if (this.entries.size > MAX_CODEX_ACTIVE_ITEMS) {
      const oldest = this.partial.values().next().value ?? this.entries.keys().next().value
      if (oldest !== undefined) {
        this.delete(oldest)
      }
    }
  }

  *compactions(): Iterable<string> {
    for (const [id, entry] of this.entries) {
      if (entry.compaction) {
        yield id
      }
    }
  }
}
