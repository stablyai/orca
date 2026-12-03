import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexUsageRawUsage } from '../../../codex-usage/codex-usage-token-delta'

function usageCounter(value: unknown): CodexUsageRawUsage | null {
  const raw = readRecord(value)
  const fields = [
    raw.inputTokens,
    raw.cachedInputTokens,
    raw.outputTokens,
    raw.reasoningOutputTokens,
    raw.totalTokens
  ]
  if (
    !fields.every((count) => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)
  ) {
    return null
  }
  return {
    inputTokens: Number(raw.inputTokens),
    cachedInputTokens: Number(raw.cachedInputTokens),
    outputTokens: Number(raw.outputTokens),
    reasoningOutputTokens: Number(raw.reasoningOutputTokens),
    totalTokens: Number(raw.totalTokens)
  }
}

export function readCodexTurnTokenAccounting(params: unknown) {
  const usage = readRecord(readRecord(params).tokenUsage)
  const total = usageCounter(usage.total)
  const last = usageCounter(usage.last)
  return total && last ? { provider: 'codex' as const, total, last } : null
}
