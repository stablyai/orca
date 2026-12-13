import { commonVibeRates } from './model-pricing'
import type { MistralVibeUsageParsedEvent } from './types'

export function mergeVibeObservation(
  a: MistralVibeUsageParsedEvent,
  b: MistralVibeUsageParsedEvent
): MistralVibeUsageParsedEvent {
  const [selected, other] = b.timestamp < a.timestamp ? [b, a] : [a, b]
  const matches =
    (
      [
        'sessionId',
        'turnId',
        'eventKey',
        'timestamp',
        'model',
        'cwd',
        'inputTokens',
        'outputTokens',
        'cachedInputTokens',
        'reasoningOutputTokens',
        'totalTokens'
      ] as const
    ).every((key) => selected[key] === other[key]) &&
    (!selected.previousCounts ||
      !other.previousCounts ||
      (['inputTokens', 'outputTokens', 'cachedInputTokens'] as const).every(
        (key) => selected.previousCounts?.[key] === other.previousCounts?.[key]
      ))
  return {
    ...selected,
    previousEventHash:
      selected.previousEventHash ?? (matches ? other.previousEventHash : undefined),
    previousCounts: selected.previousCounts ?? (matches ? other.previousCounts : undefined),
    rates: a.model === b.model ? commonVibeRates(a.rates, b.rates) : null
  }
}
