import { extractString } from '../../shared/text/trimmed-string'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { asRecord } from '../ai-vault/parsing/session-record-fields'
import { lumoSessionHeader } from '../lumo/lumo-session-transcript'
import { readJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import { ensureNumber } from '../usage/source-input/usage-record-coercion'

function tokenCount(value: unknown): number {
  const count = ensureNumber(value)
  return Number.isSafeInteger(count) && count > 0 ? count : 0
}

export async function* readLumoUsageEvents(path: string) {
  let session: ReturnType<typeof lumoSessionHeader> = null
  let replayingParent = false
  for await (const { line, terminated } of readJsonlLinesFromOffset(path, 0)) {
    if (!terminated) {
      break
    }
    if (!session) {
      const record = parseJsonObject(line)
      session = lumoSessionHeader(record, { includeSubagents: true })
      if (!session) {
        return
      }
      replayingParent = Boolean(asRecord(record?.body)?.parent)
      continue
    }
    if (!line.includes('"model"') && !line.includes('"usage"') && !line.includes('"checkpoint"')) {
      continue
    }
    const record = parseJsonObject(line)
    const body = asRecord(record?.body)
    if (record?.kind === 'checkpoint') {
      replayingParent = false
    }
    if (record?.kind === 'model') {
      session.model = extractString(body?.model) ?? session.model
    }
    if (replayingParent || record?.kind !== 'assistant' || !body) {
      continue
    }
    const usage = asRecord(body.usage)
    const inputTokens = tokenCount(usage?.prompt_tokens)
    const outputTokens = tokenCount(usage?.completion_tokens)
    const totalTokens = inputTokens + outputTokens
    if (!totalTokens || typeof record.ts !== 'number' || record.ts <= 0) {
      continue
    }
    const timestamp = new Date(record.ts)
    if (!Number.isFinite(timestamp.getTime())) {
      continue
    }
    const completion = asRecord(asRecord(usage?.other)?.completion_tokens_details)
    yield {
      sessionId: session.sessionId,
      cwd: session.cwd,
      timestamp: timestamp.toISOString(),
      model: extractString(body.served_by) ?? session.model,
      inputTokens,
      cachedInputTokens: Math.min(inputTokens, tokenCount(usage?.cached_tokens)),
      outputTokens,
      reasoningOutputTokens: Math.min(outputTokens, tokenCount(completion?.reasoning_tokens)),
      totalTokens
    }
  }
}
