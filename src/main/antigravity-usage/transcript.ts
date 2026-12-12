import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { consumeCompleteJsonlLines } from '../ai-vault/parsing/session-scanner-jsonl-reader'
import type { MeasuredCall } from './measured-calls'
import { fillReasoning, meterKey } from './token-meter'

function tokens(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

export async function readTranscript(path: string, fallback: string): Promise<MeasuredCall[]> {
  const indexed = new Map<number, Map<string, MeasuredCall>>()
  const unindexed: MeasuredCall[] = []
  const onLine = (line: string) => {
    const row = parseJsonObject(line)
    if (!row || (row.status && row.status !== 'DONE')) {
      return
    }
    if (
      !(row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL') &&
      !(row.type === 'CHECKPOINT' && row.source === 'SYSTEM')
    ) {
      return
    }
    const cachedInputTokens = tokens(row.cache_read_tokens)
    const inputTokens =
      tokens(row.input_tokens) + tokens(row.cache_write_tokens) + cachedInputTokens
    const thinking = tokens(row.thinking_output_tokens)
    const outputTokens = tokens(row.output_tokens) || thinking + tokens(row.response_output_tokens)
    const totalTokens = inputTokens + outputTokens
    const index = row.step_index
    if (!Number.isSafeInteger(totalTokens) || !totalTokens) {
      return
    }
    const date = typeof row.created_at === 'string' ? Date.parse(row.created_at) : Number.NaN
    const call = {
      ids:
        typeof row.response_id === 'string' && row.response_id.length
          ? [`11:${row.response_id}`]
          : [],
      ...(!Number.isFinite(date) ? { fileTimestamp: true as const } : {}),
      timestamp: Number.isFinite(date) ? new Date(date).toISOString() : fallback,
      model: typeof row.model === 'string' ? row.model.trim() || null : null,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningOutputTokens: Math.min(thinking, outputTokens),
      ...(outputTokens && row.thinking_output_tokens == null
        ? { reasoningUnknown: true as const }
        : {}),
      totalTokens
    }
    if (typeof index === 'number' && Number.isSafeInteger(index) && index >= 0) {
      const step = indexed.get(index) ?? new Map<string, MeasuredCall>()
      const id = call.ids[0] ?? `anonymous:${meterKey(call)}:${call.model ?? ''}`
      const prior = step.get(id)
      if (prior) {
        fillReasoning(call, prior)
      }
      step.set(id, { ...call, stepIndex: index })
      indexed.set(index, step)
    } else {
      unindexed.push(call)
    }
  }
  const { trailingPartialLine } = await consumeCompleteJsonlLines({ path, start: 0, onLine })
  if (trailingPartialLine) {
    onLine(trailingPartialLine)
  }
  return [...Array.from(indexed.values()).flatMap((step) => [...step.values()]), ...unindexed]
}
