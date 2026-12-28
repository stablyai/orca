import type { GrokUsageTokenTotals } from '#shared/agent-usage/analytics/grok-usage-types'
import type { GrokUsagePersistedFile } from './types'

export function validGrokTotals(row: GrokUsageTokenTotals): boolean {
  return (
    row != null &&
    [
      row.inputTokens,
      row.cachedInputTokens,
      row.cacheCreationTokens,
      row.outputTokens,
      row.reasoningOutputTokens,
      row.totalTokens
    ].every((value) => Number.isSafeInteger(value) && value >= 0) &&
    row.totalTokens > 0 &&
    row.inputTokens + row.outputTokens <= row.totalTokens &&
    row.cachedInputTokens + row.cacheCreationTokens <= row.inputTokens &&
    row.reasoningOutputTokens <= row.outputTokens
  )
}

export function normalizeGrokUsagePersistedFiles(
  files: GrokUsagePersistedFile[]
): GrokUsagePersistedFile[] {
  return files.filter(
    (file) =>
      file != null &&
      typeof file.path === 'string' &&
      typeof file.fingerprint === 'string' &&
      Number.isFinite(file.mtimeMs) &&
      (file.cwd === null || typeof file.cwd === 'string') &&
      Array.isArray(file.turns) &&
      file.turns.every(
        (turn) =>
          validGrokTotals(turn) &&
          typeof turn.timestamp === 'string' &&
          Number.isFinite(Date.parse(turn.timestamp)) &&
          (turn.model === null || typeof turn.model === 'string')
      )
  )
}
