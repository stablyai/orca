export type RuntimeTerminalDataMeta = Readonly<{
  seq?: number
  rawLength?: number
  transformed?: boolean
  cwd?: string
}>

export type PublishedEscapeTail = Readonly<{ before: string; after: string; beforeEsc?: number }>

// Keep this hint out of queued chunk metadata. Growing escape prefixes may be several KiB each.
export type TerminalDataListener = (
  data: string,
  meta?: RuntimeTerminalDataMeta,
  escapeTail?: PublishedEscapeTail
) => void

export class RuntimeTerminalStreamConsumers {
  private readonly dataListeners = new Map<string, Set<TerminalDataListener>>()

  subscribe(ptyId: string, listener: TerminalDataListener): () => void {
    const listeners = this.dataListeners.get(ptyId) ?? new Set<TerminalDataListener>()
    listeners.add(listener)
    this.dataListeners.set(ptyId, listeners)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        this.dataListeners.delete(ptyId)
      }
    }
  }

  publish(
    ptyId: string,
    data: string,
    getMeta: () => RuntimeTerminalDataMeta,
    escapeTail?: PublishedEscapeTail
  ): void {
    const listeners = this.dataListeners.get(ptyId)
    if (!listeners) {
      return
    }
    const meta = getMeta()
    for (const listener of listeners) {
      try {
        listener(data, meta, escapeTail)
      } catch (error) {
        // Why: this hot path avoids a per-chunk closure while preserving listener isolation.
        console.error('[runtime] pty-data listener threw', error)
      }
    }
  }
}
