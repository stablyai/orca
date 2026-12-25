import type { TerminalSideEffectBatch } from '../../../../../../shared/terminal/output/terminal-side-effect-facts'

// Coalesce title-only IPC bursts across PTYs into one store write per window while keeping leading edges and non-title facts immediate.
const TITLE_FACT_BURST_WINDOW_MS = 33

function isTitleOnlyLiveBatch(batch: TerminalSideEffectBatch): boolean {
  return (
    !batch.replay && batch.facts.length > 0 && batch.facts.every((fact) => fact.kind === 'title')
  )
}

export function createTerminalSideEffectBurstQueue(
  dispatchBatches: (batches: readonly TerminalSideEffectBatch[]) => void
): {
  enqueue: (batch: TerminalSideEffectBatch) => void
  flush: () => void
} {
  const pending: TerminalSideEffectBatch[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastFlushAt = 0

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const flush = (): void => {
    clearTimer()
    if (pending.length === 0) {
      return
    }
    lastFlushAt = Date.now()
    dispatchBatches(pending.splice(0))
  }

  const enqueue = (batch: TerminalSideEffectBatch): void => {
    if (!isTitleOnlyLiveBatch(batch)) {
      clearTimer()
      if (pending.length === 0) {
        dispatchBatches([batch])
        return
      }
      const batches = pending.splice(0)
      batches.push(batch)
      dispatchBatches(batches)
      return
    }
    const now = Date.now()
    const elapsed = now >= lastFlushAt ? now - lastFlushAt : TITLE_FACT_BURST_WINDOW_MS
    if (timer === null && pending.length === 0 && elapsed >= TITLE_FACT_BURST_WINDOW_MS) {
      lastFlushAt = now
      dispatchBatches([batch])
      return
    }
    pending.push(batch)
    if (timer === null) {
      timer = setTimeout(flush, Math.max(0, TITLE_FACT_BURST_WINDOW_MS - elapsed))
      timer.unref?.()
    }
  }

  return { enqueue, flush }
}
