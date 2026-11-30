import type { IngestBatchItem } from './agent-hook-ingest-host-protocol'

const DEFAULT_BATCH_FLUSH_MS = 16
const DEFAULT_MAX_BATCH_ITEMS = 64

/**
 * Coalesces stateless hook ingest items over one MessagePort. Preserves arrival order for all
 * hook and transport-interference items, collapses duplicate Claude statusline reports within
 * the same window, and arms no timer while idle.
 */
export class AgentHookIngestBatcher {
  private items: IngestBatchItem[] = []
  private statusLineIndex = -1
  private flushTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly onFlush: (items: IngestBatchItem[]) => void,
    private readonly flushMs = DEFAULT_BATCH_FLUSH_MS,
    private readonly maxItems = DEFAULT_MAX_BATCH_ITEMS
  ) {}

  enqueue(item: IngestBatchItem): void {
    if (item.kind === 'claude-statusline' && this.statusLineIndex >= 0) {
      const existing = this.items[this.statusLineIndex]
      if (
        existing &&
        existing.kind === 'claude-statusline' &&
        existing.statusHookGeneration === item.statusHookGeneration
      ) {
        this.items[this.statusLineIndex] = {
          kind: 'claude-statusline',
          statusLineEvent: item.statusLineEvent ?? existing.statusLineEvent,
          modelReport: item.modelReport ?? existing.modelReport,
          statusHookGeneration: item.statusHookGeneration
        }
        return
      }
    }

    if (item.kind === 'claude-statusline') {
      this.statusLineIndex = this.items.length
    }
    this.items.push(item)

    if (this.items.length >= this.maxItems) {
      this.flush()
      return
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined
        this.flush()
      }, this.flushMs)
    }
  }

  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
    if (this.items.length === 0) {
      return
    }
    const batch = this.items
    this.items = []
    this.statusLineIndex = -1
    this.onFlush(batch)
  }

  dispose(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
    this.items = []
    this.statusLineIndex = -1
  }
}
