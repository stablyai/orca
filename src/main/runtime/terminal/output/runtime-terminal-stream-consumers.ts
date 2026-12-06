export type RuntimeTerminalDataMeta = Readonly<{
  seq?: number
  rawLength?: number
  transformed?: boolean
  cwd?: string
}>

export type RuntimeTerminalReplacementScreen = Readonly<{
  data: string
  cols: number
  rows: number
  seq: number
}>

type ScreenListener = (screen: RuntimeTerminalReplacementScreen) => void

type TerminalDataListener = (data: string, meta?: RuntimeTerminalDataMeta) => void

export class RuntimeTerminalStreamConsumers {
  private readonly dataListeners = new Map<string, Set<TerminalDataListener>>()

  private readonly screenListeners = new Map<string, Set<ScreenListener>>()

  subscribeToReplacementScreen(ptyId: string, listener: ScreenListener): () => void {
    const listeners = this.screenListeners.get(ptyId) ?? new Set<ScreenListener>()
    listeners.add(listener)
    this.screenListeners.set(ptyId, listeners)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) {
        this.screenListeners.delete(ptyId)
      }
    }
  }

  publishReplacementScreen(ptyId: string, screen: RuntimeTerminalReplacementScreen): void {
    for (const listener of this.screenListeners.get(ptyId) ?? []) {
      try {
        listener(screen)
      } catch (error) {
        console.error('[runtime] pty replacement screen listener threw', error)
      }
    }
  }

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

  publish(ptyId: string, data: string, getMeta: () => RuntimeTerminalDataMeta): void {
    const listeners = this.dataListeners.get(ptyId)
    if (!listeners) {
      return
    }
    const meta = getMeta()
    for (const listener of listeners) {
      try {
        listener(data, meta)
      } catch (error) {
        // Why: this hot path avoids a per-chunk closure while preserving listener isolation.
        console.error('[runtime] pty-data listener threw', error)
      }
    }
  }
}
