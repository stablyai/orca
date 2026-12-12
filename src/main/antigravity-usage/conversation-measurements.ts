import type { MeasuredCall, UsageReading } from './measured-calls'

export type Measurement = UsageReading & {
  trajectoryTimestamp?: string
  model: string | null
  timestamp: string | null
  knownReasoning: number
}

function compatible(a: UsageReading, b: UsageReading) {
  return (
    a.inputTokens === b.inputTokens &&
    a.cachedInputTokens === b.cachedInputTokens &&
    a.outputTokens === b.outputTokens &&
    (a.reasoningOutputTokens === null ||
      b.reasoningOutputTokens === null ||
      a.reasoningOutputTokens === b.reasoningOutputTokens)
  )
}

function mirror(primary: UsageReading, attempt: UsageReading) {
  if (!compatible(primary, attempt)) {
    return false
  }
  if (primary.responseId && attempt.responseId) {
    return primary.responseId === attempt.responseId
  }
  return (
    (!primary.messageId || !attempt.messageId || primary.messageId === attempt.messageId) &&
    (!primary.providerMessageId ||
      !attempt.providerMessageId ||
      primary.providerMessageId === attempt.providerMessageId)
  )
}

function identity(reading: UsageReading) {
  if (reading.responseId) {
    return `response:${reading.responseId}`
  }
  if (reading.providerMessageId) {
    return `provider:${reading.providerMessageId}`
  }
  if (reading.messageId) {
    return `message:${reading.messageId}`
  }
  return null
}

function measure(row: MeasuredCall, value: UsageReading): Measurement {
  return {
    ...value,
    model: row.model,
    timestamp: row.timestamp,
    trajectoryTimestamp: row.trajectoryTimestamp,
    knownReasoning: 0
  }
}

export function supplement(target: Measurement, copy: Measurement) {
  if (!compatible(target, copy)) {
    return false
  }
  target.model ??= copy.model
  target.timestamp ??= copy.timestamp
  target.trajectoryTimestamp ??= copy.trajectoryTimestamp
  target.reasoningOutputTokens ??= copy.reasoningOutputTokens
  target.knownReasoning = Math.max(target.knownReasoning, copy.knownReasoning)
  return (
    target.reasoningOutputTokens === null || target.reasoningOutputTokens >= target.knownReasoning
  )
}

function rowOrder(a: MeasuredCall, b: MeasuredCall) {
  return (
    (a.index ?? Infinity) - (b.index ?? Infinity) ||
    (a.timestamp ?? '').localeCompare(b.timestamp ?? '') ||
    (a.primary?.responseId ?? '').localeCompare(b.primary?.responseId ?? '') ||
    JSON.stringify(a).localeCompare(JSON.stringify(b))
  )
}

type Observation = {
  row: MeasuredCall
  primary: Measurement | null
  retries: Measurement[]
  ambiguous: boolean
}

function observe(row: MeasuredCall): Observation {
  const primary = row.primary && measure(row, row.primary)
  const retries = row.attempts.map((attempt) => measure(row, attempt))
  if (!primary) {
    return { row, primary, retries, ambiguous: false }
  }
  const index = retries.findIndex((value) => mirror(primary, value))
  if (index !== -1) {
    const copy = retries.splice(index, 1)[0]!
    primary.responseId ??= copy.responseId
    supplement(primary, copy)
    return { row, primary, retries, ambiguous: false }
  }
  // A list without a primary mirror does not establish an additive breakdown.
  const ambiguous =
    retries.length > 1 ||
    (retries.length === 1 &&
      (!primary.responseId ||
        !retries[0]!.responseId ||
        primary.responseId === retries[0]!.responseId))
  return { row, primary, retries, ambiguous }
}

// Keep all identified attempts. Anonymous attempts are meaningful only as a list.
function selectRetries(lists: Measurement[][]) {
  if (lists.length === 1) {
    return { readings: lists[0]!, conflict: false }
  }
  const identified: Measurement[] = []
  const ids = new Set<string>()
  const copies = lists.map((list) => {
    const local = new Set<string>()
    const anonymous: Measurement[] = []
    for (const retry of list) {
      const id = identity(retry)
      if (id) {
        ids.add(id)
        local.add(id)
        identified.push(retry)
      } else {
        anonymous.push(retry)
      }
    }
    return { count: local.size, anonymous }
  })
  const complete = copies.find((copy) => copy.count === ids.size)
  const reference = (complete ?? copies[0]!).anonymous
  const agrees = copies.every(
    ({ anonymous }) =>
      anonymous.length === reference.length &&
      anonymous.every((reading, index) => compatible(reading, reference[index]!))
  )
  // Without a complete copy or agreement, the unnamed entries may already have IDs elsewhere.
  return {
    readings: identified.concat(agrees || complete ? reference : []),
    conflict: !agrees
  }
}

// Identity is scoped to this conversation. Only strong response IDs can cross a fork.
export function measureConversation(calls: MeasuredCall[]) {
  const observations = calls.toSorted(rowOrder).map(observe)
  const steps = new Map<number, Observation>()
  const originals = new Map<string, Measurement>()
  const generations: Observation[] = []
  for (const item of observations) {
    if (item.row.kind === 'generation') {
      generations.push(item)
    } else if (item.row.kind === 'step' && item.row.index !== undefined) {
      steps.set(item.row.index, item)
    }
    if (item.primary?.responseId) {
      originals.set(item.primary.responseId, item.primary)
    }
  }

  const suppressed = new Set<Observation>()
  const nested = new Set<Measurement>()
  const anonymous = new Map<Measurement, Measurement>()
  const independent = new Set(Array.from(steps.values(), (step) => step.primary?.responseId))
  let conflict = false
  for (const item of generations) {
    const { primary, row, retries, ambiguous } = item
    const linked = [...new Set(row.stepIndices)].flatMap((index) => steps.get(index) ?? [])
    const time = linked.flatMap((step) => step.row.timestamp ?? []).sort()[0]
    for (const value of [primary, ...retries]) {
      if (value) {
        value.timestamp ??= time ?? null
      }
    }
    if (!primary) {
      continue
    }
    const referenced = new Set<Measurement>()
    if (ambiguous) {
      for (const attempt of retries) {
        const part = attempt.responseId && originals.get(attempt.responseId)
        if (
          part &&
          compatible(part, attempt) &&
          part.inputTokens + part.outputTokens < primary.inputTokens + primary.outputTokens
        ) {
          nested.add(part)
          referenced.add(part)
          supplement(attempt, part)
        }
        if ((attempt.reasoningOutputTokens ?? 0) <= primary.outputTokens) {
          primary.knownReasoning = Math.max(
            primary.knownReasoning,
            attempt.reasoningOutputTokens ?? 0
          )
        }
      }
    }
    // An anonymous generation may link several steps but cannot erase distinct response IDs.
    const ids = new Set(linked.flatMap((s) => s.primary?.responseId ?? []))
    if (!primary.responseId && ids.size > 1) {
      suppressed.add(item)
      conflict = true
      continue
    }
    for (const step of linked) {
      const value = step.primary
      if (!value) {
        continue
      }
      if (primary.responseId && value.responseId) {
        if (ambiguous && !independent.has(primary.responseId) && referenced.has(value)) {
          suppressed.add(step)
        }
        continue
      }
      if (!compatible(value, primary)) {
        conflict = true
        suppressed.add(value.responseId ? item : step)
        continue
      }
      primary.responseId ??= value.responseId
      if (!primary.responseId) {
        if (anonymous.has(value)) {
          conflict = true
          suppressed.add(item)
        } else {
          anonymous.set(value, primary)
          supplement(primary, value)
        }
      } else {
        value.responseId ??= primary.responseId
      }
    }
  }

  const events: Measurement[] = []
  const named = new Map<string, Measurement>()
  function record(value: Measurement) {
    const id = identity(value)
    const prior = id && named.get(id)
    if (prior) {
      if (!supplement(prior, value)) {
        conflict = true
      }
      return prior
    }
    if (id) {
      named.set(id, value)
    }
    events.push(value)
    return value
  }

  const retriesByCall = new Map<Measurement, Measurement[][]>()
  for (const item of [...observations.filter((x) => x.row.kind !== 'generation'), ...generations]) {
    const { primary, retries, ambiguous } = item
    if (ambiguous) {
      conflict = true
    }
    if (!primary) {
      for (const retry of retries) {
        record(retry)
      }
      continue
    }
    if (item.row.kind === 'generation' && nested.has(primary)) {
      continue
    }
    if (suppressed.has(item)) {
      continue
    }
    const linked = anonymous.get(primary)
    const owner = linked ?? record(primary)
    if (ambiguous || !retries.length) {
      continue
    }
    const lists = retriesByCall.get(owner) ?? []
    lists.push(retries)
    retriesByCall.set(owner, lists)
  }
  for (const [owner, lists] of retriesByCall) {
    const selected = selectRetries(lists)
    conflict ||= selected.conflict
    for (const retry of selected.readings) {
      retry.timestamp ??= owner.timestamp
      retry.model ??= owner.model
      record(retry)
    }
  }
  return { events, conflict }
}
