import type { TerminalSideEffectBatch } from '../../../../../../shared/terminal/output/terminal-side-effect-facts'

// Bounded handoff buffering bridges watcher removal and async pane registration because replay cannot restore live bells/done. Never-consumed PTYs still drop facts.
const HANDOFF_FACT_BUFFER_TTL_MS = 15_000
const MAX_HANDOFF_FACT_BATCHES = 64
const MAX_HANDOFF_FACT_PTYS = 32

type HandoffFactBuffer = {
  batches: TerminalSideEffectBatch[]
  expiresAtMs: number
  expiryTimer: ReturnType<typeof setTimeout>
}

const handoffFactBuffersByPtyId = new Map<string, HandoffFactBuffer>()

function deleteHandoffFactBuffer(ptyId: string): void {
  const buffer = handoffFactBuffersByPtyId.get(ptyId)
  if (buffer) {
    clearTimeout(buffer.expiryTimer)
    handoffFactBuffersByPtyId.delete(ptyId)
  }
}

export function openSideEffectHandoffBuffer(ptyId: string): void {
  const nowMs = Date.now()
  for (const [bufferedPtyId, buffer] of handoffFactBuffersByPtyId) {
    if (buffer.expiresAtMs <= nowMs) {
      deleteHandoffFactBuffer(bufferedPtyId)
    }
  }
  deleteHandoffFactBuffer(ptyId)
  if (handoffFactBuffersByPtyId.size >= MAX_HANDOFF_FACT_PTYS) {
    const oldestPtyId = handoffFactBuffersByPtyId.keys().next().value
    if (typeof oldestPtyId === 'string') {
      deleteHandoffFactBuffer(oldestPtyId)
    }
  }
  const buffer: HandoffFactBuffer = {
    batches: [],
    expiresAtMs: nowMs + HANDOFF_FACT_BUFFER_TTL_MS,
    expiryTimer: setTimeout(() => {
      if (handoffFactBuffersByPtyId.get(ptyId) === buffer) {
        handoffFactBuffersByPtyId.delete(ptyId)
      }
    }, HANDOFF_FACT_BUFFER_TTL_MS)
  }
  buffer.expiryTimer.unref?.()
  handoffFactBuffersByPtyId.set(ptyId, buffer)
}

export function bufferSideEffectHandoffBatch(batch: TerminalSideEffectBatch): void {
  const buffer = handoffFactBuffersByPtyId.get(batch.ptyId)
  if (!buffer) {
    return
  }
  if (buffer.expiresAtMs <= Date.now()) {
    deleteHandoffFactBuffer(batch.ptyId)
    return
  }
  // Why: replay batches are snapshots the next consumer requests for itself.
  if (batch.replay) {
    return
  }
  if (buffer.batches.length >= MAX_HANDOFF_FACT_BATCHES) {
    buffer.batches.shift()
  }
  buffer.batches.push(batch)
}

export function takeSideEffectHandoffBatches(ptyId: string): TerminalSideEffectBatch[] | null {
  const buffer = handoffFactBuffersByPtyId.get(ptyId)
  if (!buffer) {
    return null
  }
  deleteHandoffFactBuffer(ptyId)
  if (buffer.expiresAtMs <= Date.now()) {
    return null
  }
  return buffer.batches
}
