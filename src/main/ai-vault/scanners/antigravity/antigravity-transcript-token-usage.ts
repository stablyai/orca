import type { SessionAccumulator } from '../../session-scanner-types'

// agy reports uncached input separately from cache reads in its transcript.
export function recordAntigravityTokenUsage(
  accumulator: SessionAccumulator,
  record: Record<string, unknown>
): void {
  const { input_tokens: input, output_tokens: output, cache_read_tokens: cached } = record
  if (!isTokenCount(input) || !isTokenCount(output) || !isTokenCount(cached)) {
    return
  }
  const previous = accumulator.antigravityTokenUsage
  accumulator.antigravityTokenUsage = {
    inputTokens: (previous?.inputTokens ?? 0) + input,
    outputTokens: (previous?.outputTokens ?? 0) + output,
    cacheReadTokens: (previous?.cacheReadTokens ?? 0) + cached,
    modelSteps: (previous?.modelSteps ?? 0) + 1
  }
  accumulator.totalTokens += input + output + cached
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
