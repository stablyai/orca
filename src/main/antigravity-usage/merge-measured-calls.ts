import { meterKey, expandTotal, type Breakdown, type indexCoverage } from './generation-coverage'
import { indexIdentities, indexSteps, sameMeter } from './conversation-links'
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
  split?: Breakdown
}

function supplement(selected: Observation, copy: Observation) {
  const reading = selected.reading
  if (sameMeter(reading, copy.reading)) {
    selected.split ??= copy.split
    selected.reading = {
      ...reading,
      responseId: reading.responseId ?? copy.reading.responseId,
      reasoningOutputTokens: reading.reasoningOutputTokens ?? copy.reading.reasoningOutputTokens
    }
  }
  selected.identity ??= copy.identity
  selected.row = {
    ...selected.row,
    model: selected.row.model ?? copy.row.model,
    timestamp: selected.row.timestamp ?? copy.row.timestamp
  }
}

const priority = { step: 0, generation: 1, transcript: 2 }

// Step links permit model aliases. Without a step, conflicting named models stay separate.
function matchingModel(item: Observation) {
  return item.row.index === undefined ? item.row.model : null
}

function indexCandidates(available: Set<Observation>) {
  if (available.size <= 1) {
    const [single] = available
    return (item: Observation) => {
      if (
        !single ||
        !available.has(single) ||
        single.retry !== item.retry ||
        (item.identity && single.identity)
      ) {
        return undefined
      }
      const model = matchingModel(item)
      const other = matchingModel(single)
      return (!model || !other || model === other) && sameMeter(item.reading, single.reading)
        ? single
        : undefined
    }
  }
  const buckets = new Map<string, Observation[]>()
  const key = (
    item: Observation,
    anonymous: boolean,
    reasoning: number | null | '*',
    model: string | null | undefined
  ) =>
    JSON.stringify([
      item.retry,
      meterKey(item.reading),
      anonymous,
      reasoning,
      model === undefined ? false : model
    ])
  for (const item of available) {
    for (const value of [item.reading.reasoningOutputTokens, '*' as const]) {
      for (const model of [matchingModel(item), undefined]) {
        const id = key(item, !item.identity, value, model)
        const bucket = buckets.get(id) ?? []
        bucket.push(item)
        buckets.set(id, bucket)
      }
    }
  }
  return (item: Observation) => {
    const exact = item.reading.reasoningOutputTokens
    const fallback = exact === null ? '*' : null
    const model = matchingModel(item)
    for (const value of [exact, fallback] as const) {
      for (const name of model === null ? [null, undefined] : [model, null]) {
        for (const anonymous of item.identity ? [true] : [false, true]) {
          const bucket = buckets.get(key(item, anonymous, value, name))
          while (bucket?.length) {
            const candidate = bucket.pop()
            if (candidate && available.has(candidate)) {
              return candidate
            }
          }
        }
      }
    }
    return undefined
  }
}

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
          Number(b.reading.reasoningOutputTokens === null) ||
        Number(!a.identity) - Number(!b.identity)
    )
    const matchCandidate = indexCandidates(available)
    const unmatchedLogs: Observation[] = []
    for (const item of remaining) {
      const match = (item.identity ? byId.get(item.identity) : undefined) ?? matchCandidate(item)
      if (match) {
        supplement(match, item)
        available.delete(match)
      } else if (!item.identity && item.row.kind === 'transcript' && item.row.index !== undefined) {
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
  return selected
}

function collectSlots(sources: Source[], coverage: ReturnType<typeof indexCoverage>) {
  const rows = sources.flatMap((source) => source.calls)
  const identify = indexIdentities(rows)
  const linkedStep = indexSteps(rows)
  const slots = new Map<string, Observation[]>()
  for (const source of sources) {
    for (const row of source.calls) {
      const index = linkedStep(row)
      const observe = (reading: UsageReading, retry: boolean): Observation | null => {
        const split = coverage(reading)
        return split === 'component'
          ? null
          : { row, source, reading, identity: identify(reading), retry, split }
      }
      const primary = row.primary && observe(row.primary, false)
      const attempts = row.attempts
        .map((attempt) => observe(attempt, true))
        .filter((item) => item !== null)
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
      group.push(...attempts)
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

export function resolveConversation(
  sources: Source[],
  coverage: ReturnType<typeof indexCoverage>,
  recorded: Set<string>
) {
  const readings = Array.from(collectSlots(sources, coverage).values()).flatMap(selectSlot)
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
  return events.flatMap(({ row, reading: total, source, split }) => {
    if (total.responseId && recorded.has(total.responseId)) {
      return []
    }
    const parts = expandTotal(total, split)
    const fresh = split
      ? parts.filter((part) => !part.responseId || !recorded.has(part.responseId))
      : parts
    if (total.responseId) {
      recorded.add(total.responseId)
    }
    return fresh.map((reading) => {
      if (reading.responseId) {
        recorded.add(reading.responseId)
      }
      return {
        ...reading,
        reasoningOutputTokens: reading.reasoningOutputTokens ?? 0,
        totalTokens: reading.inputTokens + reading.outputTokens,
        timestamp:
          row.timestamp ?? new Date(Math.max(source.mtimeMs, source.walMtimeMs)).toISOString(),
        model: row.model,
        cwd: source.cwd
      }
    })
  })
}
