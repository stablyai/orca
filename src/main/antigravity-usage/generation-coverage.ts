import type { ConversationReadings, MeasuredCall, UsageReading } from './measured-calls'
import { indexIdentities, meterKey } from './conversation-links'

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

type Meter = ReturnType<typeof responseMeter>

export type Breakdown = {
  attempts: UsageReading[]
  named: number
}

function knownReasoning(evidence: Map<Meter, number>, reading: UsageReading) {
  if (reading.reasoningOutputTokens !== null || !reading.responseId) {
    return reading
  }
  const known = evidence.get(responseMeter(reading))
  return known === undefined ? reading : { ...reading, reasoningOutputTokens: known }
}

function sumReasoning(parts: UsageReading[]) {
  return parts.reduce((sum, part) => sum + (part.reasoningOutputTokens ?? 0), 0)
}

// A fork may explain an ancestor's total, but cannot suppress the ancestor's individual calls.
export function indexCoverage(sources: Iterable<ConversationReadings>) {
  const reasoning = new Map<Meter, number>()
  const totals = new Map<Meter, Breakdown>()
  const verified = new Set<MeasuredCall>()
  const history = Array.from(sources)
  const remember = (value: UsageReading | null) => {
    if (value?.responseId && value.reasoningOutputTokens !== null) {
      const key = responseMeter(value)
      if (!reasoning.has(key)) {
        reasoning.set(key, value.reasoningOutputTokens)
      }
    }
  }
  let matchPart: ReturnType<typeof indexIdentities> | undefined
  const complete = (reading: UsageReading) => knownReasoning(reasoning, reading)
  for (const source of history) {
    for (const row of source.calls) {
      remember(row.primary)
      row.attempts.forEach(remember)
    }
    const generations = source.calls.filter(
      (row) => row.kind === 'generation' && row.attempts.length > 1
    )
    if (!generations.length) {
      continue
    }
    const independent = new Set(
      source.calls.flatMap((row) =>
        row.kind === 'step'
          ? [row.primary, ...row.attempts].flatMap((value) =>
              value?.responseId ? [responseMeter(value)] : []
            )
          : []
      )
    )
    for (const row of generations) {
      const { primary } = row
      if (!primary || !exactBreakdown(primary, row.attempts)) {
        continue
      }
      const attempts = row.attempts.map((part) => {
        if (part.responseId || (!part.messageId && !part.providerMessageId)) {
          return part
        }
        // Across sessions an alias needs both a unique response and the same measured amounts.
        matchPart ??= indexIdentities(
          history.flatMap((entry) => entry.calls),
          true
        )
        return matchPart(part).reading
      })
      const key = responseMeter(primary)
      const ids = attempts.flatMap((a) => (a.responseId ? [a.responseId] : []))
      if (new Set(ids).size !== ids.length) {
        continue
      }
      if (
        primary.responseId &&
        !ids.includes(primary.responseId) &&
        independent.has(key) &&
        attempts.some((part) => independent.has(responseMeter(part)))
      ) {
        continue
      }
      verified.add(row)
      attempts.forEach(remember)
      if (ids.length > (totals.get(key)?.named ?? -1)) {
        totals.set(key, { attempts, named: ids.length })
      }
    }
  }
  const splitOf = (value: UsageReading) =>
    totals.size ? totals.get(responseMeter(value)) : undefined
  return { complete, splitOf, verified }
}

type Coverage = ReturnType<typeof indexCoverage>

// Keep aggregate and attempt identities separate. A response ID can name both.
export function createClaims(coverage: Coverage) {
  const claimed = new Set<string>()
  const expanded = new Set<Breakdown>()
  return (reading: UsageReading, split?: Breakdown): UsageReading[] => {
    const total = coverage.complete(reading)
    if (!split) {
      if (total.responseId) {
        if (claimed.has(total.responseId)) {
          return []
        }
        claimed.add(total.responseId)
      }
      return [total]
    }

    const pending = [{ total, split }]
    const parts: UsageReading[] = []
    const summaries: UsageReading[] = []
    let overlap = false
    while (pending.length) {
      const entry = pending.pop()
      if (!entry || expanded.has(entry.split)) {
        overlap = true
        continue
      }
      expanded.add(entry.split)
      summaries.push(entry.total)
      for (const part of entry.split.attempts) {
        const nested = coverage.splitOf(part)
        if (nested) {
          pending.push({ total: part, split: nested })
        } else {
          parts.push(coverage.complete(part))
        }
      }
    }
    const fresh: UsageReading[] = []
    for (const part of parts) {
      if (!part.responseId || !claimed.has(part.responseId)) {
        fresh.push(part)
        if (part.responseId) {
          claimed.add(part.responseId)
        }
      } else {
        overlap = true
      }
    }
    for (const summary of summaries) {
      if (summary.responseId) {
        claimed.add(summary.responseId)
      }
    }
    if (
      !overlap &&
      (parts.some((part) => !part.responseId) ||
        (total.reasoningOutputTokens !== null &&
          sumReasoning(parts) !== total.reasoningOutputTokens))
    ) {
      return [total]
    }
    // Only a single unknown component can be assigned the exact reasoning balance.
    if (overlap && fresh.length && total.reasoningOutputTokens !== null) {
      const unknown = parts.filter((part) => part.reasoningOutputTokens === null)
      const remaining = total.reasoningOutputTokens - sumReasoning(parts)
      if (unknown.length === 1 && remaining >= 0 && remaining <= unknown[0].outputTokens) {
        return fresh.map((part) =>
          part === unknown[0] ? { ...part, reasoningOutputTokens: remaining } : part
        )
      }
    }
    return fresh
  }
}
