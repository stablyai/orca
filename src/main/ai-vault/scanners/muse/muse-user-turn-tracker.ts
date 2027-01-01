import { arrayValue, asRecord } from '../../parsing/session-record-fields'

// Muse 1.5.5 prepends `[Image #N] ` to started.prompt for image skill turns; 1.4.25 appends it.
const MUSE_SLASH_PROMPT = /^(?:\[Image #\d+\]\s+)*\/\S/
const MAX_SETTLED_RUN_IDS = 16_384

export function extractMuseRefillTexts(value: unknown): string[] {
  return arrayValue(value).flatMap((block) => {
    const text = asRecord(block)?.text
    return typeof text === 'string' && text.trim() ? [text] : []
  })
}

export function createMuseUserTurnTracker<T>(
  maxPendingBytes: number,
  onEmit: (text: string, meta: T) => void
) {
  const settled = new Set<string>()
  const pending = new Map<string, { text: string | null; meta: T; bytes: number }>()
  let pendingBytes = 0
  const drop = (runId: string) => {
    const entry = pending.get(runId)
    if (entry) {
      pending.delete(runId)
      pendingBytes -= entry.bytes
    }
  }
  const settle = (runId: string) => {
    if (!settled.has(runId) && settled.size >= MAX_SETTLED_RUN_IDS) {
      settled.delete(settled.values().next().value!)
    }
    settled.add(runId)
  }
  const flush = (stopAtRunId?: string): boolean => {
    if (stopAtRunId !== undefined && !pending.has(stopAtRunId)) {
      return false
    }
    let emitted = false
    for (const [key, entry] of pending) {
      drop(key)
      settle(key)
      if (entry.text !== null) {
        onEmit(entry.text, entry.meta)
        emitted = true
      }
      if (key === stopAtRunId) {
        break
      }
    }
    return emitted
  }
  return {
    acceptIntent(intentId: string | null): void {
      if (intentId) {
        drop(intentId)
        flush()
        settle(intentId)
      } else {
        flush()
      }
    },
    observeRunEvent(kind: unknown, runId: string | null, prompt: unknown, createMeta: () => T) {
      if (!runId) {
        return
      }
      if (kind === 'started' || kind === 'user_prompt_display') {
        const isDisplay = kind === 'user_prompt_display'
        const text =
          typeof prompt === 'string' && (isDisplay ? prompt.trim() : MUSE_SLASH_PROMPT.test(prompt))
            ? prompt
            : null
        const existing = pending.get(runId)
        if (settled.has(runId) || (isDisplay ? !text : existing && (existing.text || !text))) {
          return
        }
        const bytes = Buffer.byteLength(runId) + (text ? Buffer.byteLength(text) : 0)
        pendingBytes += bytes - (existing?.bytes ?? 0)
        pending.set(runId, { text, meta: existing?.meta ?? createMeta(), bytes })
        while (pendingBytes > maxPendingBytes && pending.size > 1) {
          drop(pending.keys().next().value!)
        }
        return
      }
      if (kind === 'terminal') {
        flush(runId)
        settled.delete(runId)
      } else if (
        kind === 'assistant_message_committed' ||
        kind === 'assistant_tool_calls_committed' ||
        kind === 'tool_result_batch_committed'
      ) {
        flush(runId)
      }
    },
    flushAll(): boolean {
      const emitted = flush()
      settled.clear()
      return emitted
    },
    pendingBytes: () => pendingBytes
  }
}
