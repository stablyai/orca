type RendererTerminalSerializerWaiter = {
  afterGeneration: number
  finish: (ready: boolean) => void
}

type TerminalSerializerRecord = {
  /** A window reported that its xterm can answer for the process that runs now. */
  ready: boolean
  /** The latest report's number, 0 before the first. */
  generation: number
}

export class RendererTerminalSerializerReadiness {
  // Never restarts per terminal: a forgotten one must still count above what a waiter saw before.
  private generationSequence = 0
  private readonly recordByPtyId = new Map<string, TerminalSerializerRecord>()
  private readonly waitersByPtyId = new Map<string, Set<RendererTerminalSerializerWaiter>>()

  has(ptyId: string): boolean {
    return this.recordByPtyId.get(ptyId)?.ready === true
  }

  generation(ptyId: string): number {
    return this.recordByPtyId.get(ptyId)?.generation ?? 0
  }

  beginIncarnation(ptyId: string, inheritReady = false): void {
    const record = this.recordByPtyId.get(ptyId)
    if (!record) {
      this.recordByPtyId.set(ptyId, { ready: false, generation: 0 })
    } else if (!inheritReady) {
      record.ready = false
    }
  }

  markReady(ptyId: string): void {
    const generation = ++this.generationSequence
    this.recordByPtyId.set(ptyId, { ready: true, generation })
    const waiters = this.waitersByPtyId.get(ptyId)
    if (!waiters) {
      return
    }
    for (const waiter of waiters) {
      if (generation > waiter.afterGeneration) {
        waiter.finish(true)
      }
    }
  }

  /** Waiters stay: the same terminal id can start again, and each waiter has its own end. */
  clear(ptyId: string): void {
    this.recordByPtyId.delete(ptyId)
  }

  wait(
    ptyId: string,
    afterGeneration: number,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<boolean> {
    if (this.generation(ptyId) > afterGeneration) {
      return Promise.resolve(true)
    }
    if (signal?.aborted) {
      return Promise.resolve(false)
    }

    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      let settled = false
      let waiters = this.waitersByPtyId.get(ptyId)
      if (!waiters) {
        waiters = new Set()
        this.waitersByPtyId.set(ptyId, waiters)
      }

      const onAbort = (): void => finish(false)
      const waiter: RendererTerminalSerializerWaiter = {
        afterGeneration,
        finish: (ready) => finish(ready)
      }
      const finish = (ready: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        signal?.removeEventListener('abort', onAbort)
        waiters.delete(waiter)
        if (waiters.size === 0) {
          this.waitersByPtyId.delete(ptyId)
        }
        resolve(ready)
      }

      waiters.add(waiter)
      signal?.addEventListener('abort', onAbort, { once: true })
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => finish(false), timeoutMs)
        if (typeof timer.unref === 'function') {
          timer.unref()
        }
      }
    })
  }
}
