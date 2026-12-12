import type { ConversationReadings, MeasuredCall, UsageReading } from './measured-calls'

export function meterKey(reading: UsageReading) {
  return [reading.inputTokens, reading.cachedInputTokens, reading.outputTokens].join('/')
}

function exactBreakdown(total: UsageReading, attempts: UsageReading[]) {
  let input = 0
  let cached = 0
  let output = 0
  let reasoning = 0
  let unknownOutput = 0
  for (const attempt of attempts) {
    input += attempt.inputTokens
    cached += attempt.cachedInputTokens
    output += attempt.outputTokens
    reasoning += attempt.reasoningOutputTokens ?? 0
    if (attempt.reasoningOutputTokens === null) {
      unknownOutput += attempt.outputTokens
    }
  }
  return (
    input === total.inputTokens &&
    cached === total.cachedInputTokens &&
    output === total.outputTokens &&
    (total.reasoningOutputTokens === null ||
      (reasoning <= total.reasoningOutputTokens &&
        total.reasoningOutputTokens <= reasoning + unknownOutput))
  )
}

function responseMeter(reading: UsageReading) {
  return JSON.stringify([reading.responseId, meterKey(reading)])
}

// Coverage is about a particular total, never an alias between its response IDs.
export function indexCoverage(sources: Iterable<ConversationReadings>) {
  const independent = new Set<string>()
  const generations: MeasuredCall[] = []
  for (const source of sources) {
    for (const row of source.calls) {
      if (row.kind === 'generation' && row.attempts.length > 1) {
        generations.push(row)
      } else if (row.kind === 'step') {
        for (const reading of [row.primary, ...row.attempts]) {
          if (reading?.responseId) {
            independent.add(responseMeter(reading))
          }
        }
      }
    }
  }
  const breakdowns: { primary: UsageReading; attempts: UsageReading[] }[] = []
  const keepTotal = new Set<UsageReading | string>()
  const totalKey = (primary: UsageReading) =>
    primary.responseId ? responseMeter(primary) : primary
  const replaced = new Set<string>()
  const local = new Set<UsageReading>()
  const omit = (reading: UsageReading) => {
    local.add(reading)
    if (reading.responseId) {
      replaced.add(responseMeter(reading))
    }
  }
  for (const { primary, attempts } of generations) {
    if (!primary || !exactBreakdown(primary, attempts)) {
      continue
    }
    const ids = new Set(attempts.map((attempt) => attempt.responseId).filter(Boolean))
    if (ids.size < attempts.filter((attempt) => attempt.responseId).length) {
      continue
    }
    if (
      primary.responseId &&
      !ids.has(primary.responseId) &&
      independent.has(responseMeter(primary)) &&
      attempts.some((attempt) => independent.has(responseMeter(attempt)))
    ) {
      continue
    }
    breakdowns.push({ primary, attempts })
    if (
      ids.size !== attempts.length ||
      (primary.reasoningOutputTokens !== null &&
        attempts.some((attempt) => attempt.outputTokens && attempt.reasoningOutputTokens === null))
    ) {
      keepTotal.add(totalKey(primary))
    }
  }
  // Copies must agree on a representation or they can suppress both the total and its parts.
  for (const { primary, attempts } of breakdowns) {
    if (keepTotal.has(totalKey(primary))) {
      attempts.forEach(omit)
    } else {
      omit(primary)
    }
  }
  if (!local.size) {
    return () => false
  }
  return (reading: UsageReading) =>
    local.has(reading) || (!!reading.responseId && replaced.has(responseMeter(reading)))
}
