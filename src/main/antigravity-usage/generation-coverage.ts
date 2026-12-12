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

// Anonymous totals are local to their row. Named totals can also appear in forks.
function responseMeter(reading: UsageReading) {
  return reading.responseId ? JSON.stringify([reading.responseId, meterKey(reading)]) : reading
}

export type Breakdown = {
  attempts: UsageReading[]
  reasoning: number | null
  measuredReasoning: number
}

export function expandTotal(total: UsageReading, split?: Breakdown): UsageReading[] {
  if (!split) {
    return [total]
  }
  const reasoning = total.reasoningOutputTokens ?? split.reasoning
  if (reasoning !== null && split.measuredReasoning !== reasoning) {
    return [{ ...total, reasoningOutputTokens: reasoning }]
  }
  return split.attempts
}

type Meter = ReturnType<typeof responseMeter>

function collectEvidence(rows: MeasuredCall[]) {
  const independent = new Set<Meter>()
  const reasoning = new Map<Meter, number>()
  for (const row of rows) {
    for (const reading of [row.primary, ...row.attempts]) {
      if (!reading?.responseId) {
        continue
      }
      const key = responseMeter(reading)
      if (row.kind === 'step') {
        independent.add(key)
      }
      if (reading.reasoningOutputTokens !== null && (!reasoning.has(key) || row.kind === 'step')) {
        reasoning.set(key, reading.reasoningOutputTokens)
      }
    }
  }
  return { independent, reasoning }
}

// Select the owner of the total before expanding it into separately measured retries.
export function indexCoverage(sources: Iterable<ConversationReadings>) {
  const rows = Array.from(sources).flatMap((source) => source.calls)
  const generations = rows.filter((row) => row.kind === 'generation' && row.attempts.length > 1)
  if (!generations.length) {
    return () => undefined
  }
  const { independent, reasoning } = collectEvidence(rows)
  const coverage = new Map<Meter, Breakdown | 'component'>()
  for (const { primary, attempts } of generations) {
    if (!primary || !exactBreakdown(primary, attempts)) {
      continue
    }
    const key = responseMeter(primary)
    const ids = attempts.map((attempt) => attempt.responseId).filter(Boolean)
    if (new Set(ids).size !== ids.length) {
      continue
    }
    if (
      primary.responseId &&
      !ids.includes(primary.responseId) &&
      independent.has(key) &&
      attempts.some((attempt) => independent.has(responseMeter(attempt)))
    ) {
      continue
    }
    const parts = attempts.map((attempt) => {
      const partKey = responseMeter(attempt)
      coverage.set(partKey, 'component')
      const known = attempt.reasoningOutputTokens ?? reasoning.get(partKey)
      return known === undefined ? attempt : { ...attempt, reasoningOutputTokens: known }
    })
    if (ids.length === attempts.length && !coverage.has(key)) {
      coverage.set(key, {
        attempts: parts,
        reasoning: reasoning.get(key) ?? primary.reasoningOutputTokens,
        measuredReasoning: parts.reduce((sum, entry) => sum + (entry.reasoningOutputTokens ?? 0), 0)
      })
    }
  }
  return (reading: UsageReading) => coverage.get(responseMeter(reading))
}
