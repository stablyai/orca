import { meterKey } from './generation-coverage'
import type { MeasuredCall, UsageReading } from './measured-calls'

function aliases(reading: UsageReading): string[] {
  const keys: string[] = []
  if (reading.providerMessageId) {
    keys.push(`provider:${reading.providerMessageId}`)
  }
  if (reading.messageId) {
    keys.push(`message:${reading.messageId}`)
  }
  return keys
}

// A request shared by distinct responses cannot identify a single attempt.
export function indexIdentities(rows: MeasuredCall[]) {
  const responses = new Map<string, string | null>()
  for (const row of rows) {
    for (const reading of [row.primary, ...row.attempts]) {
      if (reading?.responseId) {
        for (const key of aliases(reading)) {
          const prior = responses.get(key)
          responses.set(
            key,
            prior === undefined || prior === reading.responseId ? reading.responseId : null
          )
        }
      }
    }
  }
  return (reading: UsageReading) => {
    if (reading.responseId) {
      return `response:${reading.responseId}`
    }
    const keys = aliases(reading)
    for (const key of keys) {
      const id = responses.get(key)
      if (id) {
        return `response:${id}`
      }
    }
    return keys.find((key) => !responses.has(key)) ?? null
  }
}

export function sameMeter(a: UsageReading, b: UsageReading) {
  return (
    meterKey(a) === meterKey(b) &&
    (a.reasoningOutputTokens === null ||
      b.reasoningOutputTokens === null ||
      a.reasoningOutputTokens === b.reasoningOutputTokens)
  )
}

export function indexSteps(rows: MeasuredCall[]) {
  const steps = new Set<number>()
  const logs = new Map<number, UsageReading[]>()
  for (const { kind, index, primary } of rows) {
    if (index === undefined) {
      continue
    }
    if (kind === 'step') {
      steps.add(index)
    } else if (kind === 'transcript' && primary) {
      const readings = logs.get(index) ?? []
      readings.push(primary)
      logs.set(index, readings)
    }
  }
  return (row: MeasuredCall) => {
    if (row.kind !== 'generation') {
      return row.index
    }
    const indices = row.stepIndices ?? []
    if (indices.length <= 1) {
      return indices[0]
    }
    const metered = indices.filter((index) => steps.has(index))
    if (metered.length) {
      return metered.length === 1 ? metered[0] : undefined
    }
    const primary = row.primary
    if (!primary) {
      return undefined
    }
    const matches = indices.filter((index) =>
      logs
        .get(index)
        ?.some(
          (log) =>
            (!log.responseId || !primary.responseId || log.responseId === primary.responseId) &&
            sameMeter(log, primary)
        )
    )
    return matches.length === 1 ? matches[0] : undefined
  }
}
