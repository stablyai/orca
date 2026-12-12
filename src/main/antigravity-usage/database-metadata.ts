import type { MeasuredCall, UsageReading } from './measured-calls'
import { child, fields, numberAt, repeatedNumbers, textAt, type Fields } from './usage-protobuf'

function usage(message: Fields): UsageReading | null {
  const cachedInputTokens = numberAt(message, 5)
  const inputTokens = numberAt(message, 2) + numberAt(message, 4) + cachedInputTokens
  const reasoningOutputTokens = message.has(9) ? numberAt(message, 9) : null
  const outputTokens = numberAt(message, 3) || (reasoningOutputTokens ?? 0) + numberAt(message, 10)
  if (
    !Number.isSafeInteger(inputTokens + outputTokens) ||
    (reasoningOutputTokens ?? 0) > outputTokens
  ) {
    throw new Error('Invalid Antigravity token count')
  }
  if (!inputTokens && !outputTokens) {
    return null
  }
  return {
    responseId: textAt(message, 11) ?? undefined,
    providerMessageId: textAt(message, 12) ?? undefined,
    messageId: textAt(message, 7) ?? undefined,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens
  }
}

function timestamp(message: Fields): string | null {
  const seconds = numberAt(message, 1)
  const nanos = numberAt(message, 2)
  return seconds > 0 && seconds < 253402300800 && nanos < 1e9
    ? new Date(seconds * 1000 + Math.floor(nanos / 1e6)).toISOString()
    : null
}

export function decodeMetadata(
  bytes: Uint8Array,
  kind: 'generation' | 'step',
  index: number | undefined
): MeasuredCall | null {
  const root = fields(bytes)
  const generation = kind === 'generation'
  const data = generation ? child(root, 1) : root
  const primary = usage(child(data, generation ? 4 : 9))
  const attempts: UsageReading[] = []
  for (const retry of data.get(generation ? 17 : 28) ?? []) {
    if (typeof retry === 'number') {
      throw new Error('Invalid Antigravity retry metadata')
    }
    const attempt = usage(child(fields(retry), 2))
    if (attempt) {
      attempts.push(attempt)
    }
  }
  if (!primary && !attempts.length) {
    return null
  }
  const model = generation ? data : child(data, 24)
  return {
    kind,
    index,
    stepIndices: generation ? repeatedNumbers(root, 2) : undefined,
    model: textAt(model, generation ? 19 : 12) ?? textAt(model, generation ? 21 : 8),
    timestamp: generation
      ? timestamp(child(child(data, 9), 4))
      : (timestamp(child(data, 8)) ?? timestamp(child(data, 1))),
    primary,
    attempts
  }
}
