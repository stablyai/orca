import { child, fields, numberAt, repeatedBytes, textAt, type Fields } from './usage-protobuf'

export type Reading = {
  responseId: string
  timestamp: string | null
  model: string | null
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number | null
}

function timestamp(message: Fields): string | null {
  const seconds = numberAt(message, 1)
  const nanos = numberAt(message, 2)
  if (!seconds || nanos >= 1e9) {
    return null
  }
  const date = new Date(seconds * 1000 + Math.floor(nanos / 1e6))
  return date.getUTCFullYear() <= 9999 ? date.toISOString() : null
}

export function decodeMetadata(bytes: Uint8Array, kind: 'generation' | 'step'): Reading[] {
  const root = fields(bytes)
  const generation = kind === 'generation'
  const data = generation ? child(root, 1) : root
  const modelFields = generation ? data : child(data, 24)
  const model =
    textAt(modelFields, generation ? 19 : 12) ?? textAt(modelFields, generation ? 21 : 8)
  const date = generation
    ? timestamp(child(child(data, 9), 4))
    : (timestamp(child(data, 8)) ?? timestamp(child(data, 1)))
  const readings: Reading[] = []
  function read(message: Fields) {
    const responseId = textAt(message, 11)
    if (!responseId) {
      return
    }
    const cachedInputTokens = numberAt(message, 5)
    const inputTokens = numberAt(message, 2) + numberAt(message, 4) + cachedInputTokens
    const thinking = message.has(9) ? numberAt(message, 9) : null
    const outputTokens = numberAt(message, 3) || (thinking ?? 0) + numberAt(message, 10)
    if (!Number.isSafeInteger(inputTokens + outputTokens)) {
      throw new Error('Invalid Antigravity token count')
    }
    if (inputTokens || outputTokens) {
      readings.push({
        responseId,
        timestamp: date,
        model,
        inputTokens,
        cachedInputTokens,
        outputTokens,
        reasoningOutputTokens: thinking !== null && thinking <= outputTokens ? thinking : null
      })
    }
  }
  read(child(data, generation ? 4 : 9))
  for (const attempt of repeatedBytes(data, generation ? 17 : 28)) {
    read(child(fields(attempt), 2))
  }
  return readings
}
