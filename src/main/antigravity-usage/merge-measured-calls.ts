import { meterKey, type indexCoverage } from './generation-coverage'
import type { MeasuredCall, UsageReading } from './measured-calls'

type Source = {
  path: string
  cwd: string | null
  mtimeMs: number
  walMtimeMs: number
  calls: MeasuredCall[]
}

type Observation = {
  row: MeasuredCall
  source: Source
  reading: UsageReading
  identity: string | null
  retry: boolean
  covered: boolean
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
function indexIdentities(rows: MeasuredCall[]) {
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

function sameMeter(a: UsageReading, b: UsageReading) {
  return (
    meterKey(a) === meterKey(b) &&
    (a.reasoningOutputTokens === null ||
      b.reasoningOutputTokens === null ||
      a.reasoningOutputTokens === b.reasoningOutputTokens)
  )
}

function linkedStep(row: MeasuredCall, steps: Set<number>) {
  if (row.kind !== 'generation') {
    return row.index
  }
  const indices = row.stepIndices ?? []
  if (indices.length === 1) {
    return indices[0]
  }
  const metered = indices.filter((index) => steps.has(index))
  return metered.length === 1 ? metered[0] : undefined
}

function supplement(selected: Observation, copy: Observation) {
  const reading = selected.reading
  if (sameMeter(reading, copy.reading)) {
    selected.reading = {
      ...reading,
      responseId: reading.responseId ?? copy.reading.responseId,
      reasoningOutputTokens: reading.reasoningOutputTokens ?? copy.reading.reasoningOutputTokens
    }
  }
  selected.covered ||= copy.covered
  selected.identity ??= copy.identity
  selected.row = {
    ...selected.row,
    model: selected.row.model ?? copy.row.model,
    timestamp: selected.row.timestamp ?? copy.row.timestamp
  }
}

const priority = { step: 0, generation: 1, transcript: 2 }

// Different layers can mirror one another. Each occurrence in a layer has one claim.
function selectSlot(items: Observation[]) {
  const selected: Observation[] = []
  const byId = new Map<string, Observation>()
  items.sort((a, b) => priority[a.row.kind] - priority[b.row.kind])
  const layers = Map.groupBy(items, (item) => `${item.row.kind}:${item.source.path}`)
  for (const layer of layers.values()) {
    const available = new Set(selected)
    const remaining: Observation[] = []
    for (const item of layer) {
      const known = item.identity && byId.get(item.identity)
      if (known) {
        supplement(known, item)
        available.delete(known)
      } else {
        remaining.push(item)
      }
    }
    remaining.sort(
      (a, b) =>
        Number(a.reading.reasoningOutputTokens === null) -
        Number(b.reading.reasoningOutputTokens === null)
    )
    const unmatchedLogs: Observation[] = []
    for (const item of remaining) {
      let match = item.identity ? byId.get(item.identity) : undefined
      if (!match) {
        for (const candidate of available) {
          if (
            candidate.retry !== item.retry ||
            (candidate.identity && item.identity) ||
            !sameMeter(candidate.reading, item.reading)
          ) {
            continue
          }
          match = candidate
          if (candidate.reading.reasoningOutputTokens === item.reading.reasoningOutputTokens) {
            break
          }
        }
      }
      if (match) {
        supplement(match, item)
        available.delete(match)
      } else if (!item.identity && item.row.kind === 'transcript') {
        unmatchedLogs.push(item)
      } else {
        selected.push(item)
      }
      if (item.identity) {
        byId.set(item.identity, match ?? item)
      }
    }
    // An anonymous revision can account for one unclaimed SQLite step, even after a retry split.
    if (unmatchedLogs.length) {
      const unclaimed = Array.from(available).filter(
        (item) => !item.retry && item.row.kind !== 'transcript'
      )
      selected.push(...unmatchedLogs.slice(unclaimed.length))
    }
  }
  return selected.filter((item) => !item.covered)
}

function collectSlots(sources: Source[], covered: ReturnType<typeof indexCoverage>) {
  const rows = sources.flatMap((source) => source.calls)
  const identify = indexIdentities(rows)
  const steps = new Set<number>()
  for (const row of rows) {
    if (row.kind === 'step' && row.index !== undefined) {
      steps.add(row.index)
    }
  }
  const slots = new Map<string, Observation[]>()
  for (const source of sources) {
    for (const row of source.calls) {
      const index = linkedStep(row, steps)
      const observe = (reading: UsageReading, retry: boolean): Observation => {
        const identity = identify(reading)
        const isCovered = covered(reading)
        return {
          row,
          source,
          reading,
          // A summary can reuse an attempt's ID. Keep its place until log matching is complete.
          identity: isCovered && identity ? `covered:${identity}:${meterKey(reading)}` : identity,
          retry,
          covered: isCovered
        }
      }
      const primary = row.primary && observe(row.primary, false)
      const attempts = row.attempts.map((attempt) => observe(attempt, true))
      const slot =
        index !== undefined
          ? `step:${index}`
          : row.kind === 'generation' && row.index !== undefined
            ? `generation:${row.index}`
            : `unindexed:${row.timestamp ?? ''}/${meterKey(row.primary ?? row.attempts[0])}`
      const group = slots.get(slot) ?? []
      slots.set(slot, group)
      if (primary) {
        const mirror = attempts.findIndex(
          (attempt) =>
            (!attempt.identity || !primary.identity || primary.identity === attempt.identity) &&
            sameMeter(attempt.reading, primary.reading)
        )
        if (mirror !== -1) {
          const [copy] = attempts.splice(mirror, 1)
          supplement(primary, copy)
        }
        group.push(primary)
      }
      group.push(...attempts.filter((item) => !item.covered))
    }
  }
  for (const group of slots.values()) {
    const stepTime = group.find((entry) => entry.row.kind === 'step' && entry.row.timestamp)?.row
      .timestamp
    if (stepTime) {
      for (const item of group) {
        if (!item.row.timestamp) {
          item.row = { ...item.row, timestamp: stepTime }
        }
      }
    }
  }
  return slots
}

export function resolveConversation(sources: Source[], covered: ReturnType<typeof indexCoverage>) {
  const readings = Array.from(collectSlots(sources, covered).values()).flatMap(selectSlot)
  readings.sort((a, b) => priority[a.row.kind] - priority[b.row.kind])
  const unique = new Map<string, Observation>()
  const events: Observation[] = []
  for (const item of readings) {
    const known = item.identity && unique.get(item.identity)
    if (known) {
      supplement(known, item)
      continue
    }
    if (item.identity) {
      unique.set(item.identity, item)
    }
    events.push(item)
  }
  return events.map(({ row, reading, source }) => ({
    ...reading,
    reasoningOutputTokens: reading.reasoningOutputTokens ?? 0,
    totalTokens: reading.inputTokens + reading.outputTokens,
    timestamp: row.timestamp ?? new Date(Math.max(source.mtimeMs, source.walMtimeMs)).toISOString(),
    model: row.model,
    cwd: source.cwd
  }))
}
