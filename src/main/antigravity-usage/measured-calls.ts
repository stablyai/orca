export type UsageReading = {
  responseId?: string
  providerMessageId?: string
  messageId?: string
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number | null
}

export type MeasuredCall = {
  kind: 'step' | 'generation' | 'transcript'
  index?: number
  stepIndices?: number[]
  timestamp: string | null
  trajectoryTimestamp?: string
  model: string | null
  primary: UsageReading | null
  attempts: UsageReading[]
}

export type ConversationReadings = {
  calls: MeasuredCall[]
  ancestorIds: string[]
}

function count(value: number) {
  return Number.isSafeInteger(value) && value >= 0
}

function validReading(reading: UsageReading) {
  return (
    !!reading &&
    count(reading.inputTokens) &&
    count(reading.outputTokens) &&
    Number.isSafeInteger(reading.inputTokens + reading.outputTokens) &&
    count(reading.cachedInputTokens) &&
    reading.cachedInputTokens <= reading.inputTokens &&
    (reading.reasoningOutputTokens === null ||
      (count(reading.reasoningOutputTokens) &&
        reading.reasoningOutputTokens <= reading.outputTokens)) &&
    [reading.responseId, reading.providerMessageId, reading.messageId].every(
      (id) => id === undefined || typeof id === 'string'
    )
  )
}

function validTimestamp(value: string) {
  return (
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  )
}

export function validCall(row: MeasuredCall) {
  return (
    !!row &&
    ['step', 'generation', 'transcript'].includes(row.kind) &&
    (row.index === undefined || count(row.index)) &&
    (row.stepIndices === undefined ||
      (Array.isArray(row.stepIndices) && row.stepIndices.every(count))) &&
    (row.timestamp === null || validTimestamp(row.timestamp)) &&
    (row.trajectoryTimestamp === undefined || validTimestamp(row.trajectoryTimestamp)) &&
    (row.model === null || typeof row.model === 'string') &&
    Array.isArray(row.attempts) &&
    row.attempts.every(validReading) &&
    (row.primary === null ? row.attempts.length > 0 : validReading(row.primary))
  )
}
