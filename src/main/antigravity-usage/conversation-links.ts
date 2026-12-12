import type { MeasuredCall, UsageReading } from './measured-calls'

export function meterKey(reading: UsageReading) {
  return [reading.inputTokens, reading.cachedInputTokens, reading.outputTokens].join('/')
}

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
export function indexIdentities(rows: MeasuredCall[], requireMeter = false) {
  const keysFor = (value: UsageReading) =>
    requireMeter
      ? aliases(value).map((key) => JSON.stringify([key, meterKey(value)]))
      : aliases(value)
  const responses = new Map<string, string | null>()
  for (const row of rows) {
    for (const reading of [row.primary, ...row.attempts]) {
      if (reading?.responseId) {
        for (const key of keysFor(reading)) {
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
      return { id: `response:${reading.responseId}`, reading }
    }
    const keys = keysFor(reading)
    if (!keys.length) {
      return { id: null, reading }
    }
    const ids = new Set<string>()
    for (const key of keys) {
      const match = responses.get(key)
      if (match) {
        ids.add(match)
      }
    }
    if (ids.size === 1) {
      const [responseId] = ids
      return { id: `response:${responseId}`, reading: { ...reading, responseId } }
    }
    return { id: keys.find((key) => !responses.has(key)) ?? null, reading }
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
    const indices = [...new Set(row.stepIndices)]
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

// Follow the references themselves. A fork need not list every ancestor.
export function orderConversations<T extends { id: string; path: string; ancestorIds: string[] }>(
  sources: Iterable<T>
) {
  const groups = Map.groupBy(sources, (record) => record.id)
  const ordered: { sessionId: string; records: T[] }[] = []
  const visited = new Set<string>()
  const stack = [...groups.keys()]
    .sort()
    .toReversed()
    .map((sessionId) => ({ sessionId, emit: false }))
  for (let item = stack.pop(); item; item = stack.pop()) {
    const { sessionId, emit } = item
    const records = groups.get(sessionId)
    if (!records) {
      continue
    }
    if (emit) {
      ordered.push({ sessionId, records: records.sort((a, b) => a.path.localeCompare(b.path)) })
    } else if (!visited.has(sessionId)) {
      visited.add(sessionId)
      stack.push({ sessionId, emit: true })
      const parents = new Set(records.flatMap((row) => row.ancestorIds))
      for (const parent of [...parents].sort().toReversed()) {
        stack.push({ sessionId: parent, emit: false })
      }
    }
  }
  return ordered
}
