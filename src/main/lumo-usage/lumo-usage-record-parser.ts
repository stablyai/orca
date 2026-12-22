import { extractString } from '../../shared/text/trimmed-string'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { asRecord } from '../ai-vault/parsing/session-record-fields'
import { lumoSessionHeader } from '../lumo/lumo-session-transcript'
import { ensureNumber } from '../usage/source-input/usage-record-coercion'

function tokenCount(value: unknown): number {
  const count = ensureNumber(value)
  return Number.isSafeInteger(count) && count > 0 ? count : 0
}

export function createLumoUsageLineParser() {
  let session: ReturnType<typeof lumoSessionHeader> | undefined
  let replayingParent = false
  return (line: string) => {
    if (session === undefined) {
      const record = parseJsonObject(line)
      session = lumoSessionHeader(record, { includeSubagents: true })
      replayingParent = Boolean(asRecord(record?.body)?.parent)
      return null
    }
    if (
      !session ||
      (!line.includes('"model"') && !line.includes('"usage"') && !line.includes('"checkpoint"'))
    ) {
      return null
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
      return null
    }
    const usage = asRecord(body.usage)
    const inputTokens = tokenCount(usage?.prompt_tokens)
    const outputTokens = tokenCount(usage?.completion_tokens)
    const totalTokens = inputTokens + outputTokens
    if (!totalTokens || typeof record.ts !== 'number' || record.ts <= 0) {
      return null
    }
    const timestamp = new Date(record.ts)
    if (!Number.isFinite(timestamp.getTime())) {
      return null
    }
    const completion = asRecord(asRecord(usage?.other)?.completion_tokens_details)
    return {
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
