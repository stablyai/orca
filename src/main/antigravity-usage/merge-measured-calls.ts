import type { MeasuredCall } from './measured-calls'
import { fillReasoning, meterValues, sameMeter, sharedMeterKey } from './token-meter'

// A request/trace alias shared by different responses cannot identify a billable call.
function callIdentities(sources: MeasuredCall[][]): Map<string, Set<string>> {
  const responses = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const source of sources) {
    for (const call of source) {
      const response = call.ids.find((id) => id.startsWith('11:'))
      if (!response) {
        continue
      }
      for (const id of call.ids) {
        if (id.startsWith('11:')) {
          continue
        }
        if (responses.has(id) && responses.get(id) !== response) {
          ambiguous.add(id)
        }
        responses.set(id, response)
      }
    }
  }
  const groups = new Map<string, Set<string>>()
  const hasResponse = (group: Set<string>) => {
    for (const key of group) {
      if (key.startsWith('11:')) {
        return true
      }
    }
    return false
  }
  // Anchor aliases before following request-only links, which can bridge distinct responses.
  for (const [alias, response] of responses) {
    if (!ambiguous.has(alias)) {
      const group = groups.get(response) ?? new Set([response])
      group.add(alias)
      groups.set(response, group)
      groups.set(alias, group)
    }
  }
  for (const source of sources) {
    for (const call of source) {
      let group: Set<string> | undefined
      for (const id of call.ids) {
        if (ambiguous.has(id)) {
          continue
        }
        const previous = groups.get(id)
        group ??= previous ?? new Set<string>()
        if (previous && previous !== group) {
          if (!id.startsWith('11:') && hasResponse(group) && hasResponse(previous)) {
            continue
          }
          let previousGroup = previous
          if (previous.size > group.size) {
            previousGroup = group
            group = previous
          }
          for (const alias of previousGroup) {
            group.add(alias)
            groups.set(alias, group)
          }
        }
        group.add(id)
        groups.set(id, group)
      }
    }
  }
  return groups
}

function compatibleReading(left: MeasuredCall, right: MeasuredCall): boolean {
  if (left.ids.length && right.ids.length) {
    return false
  }
  if (left.model && right.model && left.model !== right.model) {
    return false
  }
  const leftStep = left.stepIndex ?? left.retryOfStep
  const rightStep = right.stepIndex ?? right.retryOfStep
  if (leftStep !== undefined && rightStep !== undefined && leftStep !== rightStep) {
    return false
  }
  return (left.retryOfStep !== undefined) === (right.retryOfStep !== undefined)
}

function sameStepMeter(left: MeasuredCall, right: MeasuredCall): boolean {
  return (
    sameMeter(left, right) ||
    (left.aggregateMeter !== undefined && sameMeter(left.aggregateMeter, right)) ||
    (right.aggregateMeter !== undefined && sameMeter(right.aggregateMeter, left))
  )
}

// Prefer the same model, then try records whose model was omitted.
function indexAnonymous(calls: MeasuredCall[]) {
  const byMeter = Map.groupBy(calls, sharedMeterKey)
  const byModel = new Map<string, Map<string | null, MeasuredCall[]>>()
  return (call: MeasuredCall, meter: string, used: Set<MeasuredCall>) => {
    const rows = byMeter.get(meter)
    if (!rows) {
      return undefined
    }
    const take = (bucket?: MeasuredCall[]) => {
      while (bucket?.length && used.has(bucket.at(-1)!)) {
        bucket.pop()
      }
      return bucket?.findLast(
        (other) => !used.has(other) && compatibleReading(other, call) && sameMeter(other, call)
      )
    }
    if (!call.model) {
      return take(rows)
    }
    let models = byModel.get(meter)
    if (!models) {
      models = Map.groupBy(rows, (other) => other.model)
      byModel.set(meter, models)
    }
    return take(models.get(call.model)) ?? take(models.get(null))
  }
}

const MATCH_WINDOW_MS = 5000

// A compact log can use the step's creation time. Without a step, match occurrences one-to-one.
function indexOccurrences(calls: MeasuredCall[]) {
  const timed = Map.groupBy(
    calls
      .filter((call) => !call.fileTimestamp)
      .flatMap((call) => {
        const time = Date.parse(call.timestamp)
        const meter = sharedMeterKey(call)
        const rows = [{ call, time, meter }]
        if (call.aggregateMeter && sharedMeterKey(call.aggregateMeter) !== meter) {
          rows.push({ call, time, meter: sharedMeterKey(call.aggregateMeter) })
        }
        return rows
      }),
    (entry) => entry.meter
  )
  for (const rows of timed.values()) {
    // Consume the earliest compatible reading first so nearby calls keep their own matches.
    rows.sort((a, b) => b.time - a.time)
  }
  const anonymous = calls.filter((call) => !call.ids.length)
  const allAnonymous = indexAnonymous(anonymous)
  const fileDated = indexAnonymous(anonymous.filter((call) => call.fileTimestamp))

  return (call: MeasuredCall, used: Set<MeasuredCall>) => {
    const meter = sharedMeterKey(call)
    const rows = timed.get(meter)
    if (!call.fileTimestamp && rows) {
      while (rows.length && used.has(rows.at(-1)!.call)) {
        rows.pop()
      }
      const time = Date.parse(call.timestamp)
      let low = 0
      let high = rows.length
      while (low < high) {
        const mid = Math.floor((low + high) / 2)
        if (rows[mid].time >= time - MATCH_WINDOW_MS) {
          low = mid + 1
        } else {
          high = mid
        }
      }
      for (let i = low - 1; i >= 0 && rows[i].time <= time + MATCH_WINDOW_MS; i--) {
        const candidate = rows[i].call
        if (
          !used.has(candidate) &&
          compatibleReading(candidate, call) &&
          sameStepMeter(candidate, call)
        ) {
          return candidate
        }
      }
    }
    if (call.ids.length) {
      return undefined
    }
    return (call.fileTimestamp ? allAnonymous : fileDated)(call, meter, used)
  }
}

export function mergeMeasuredCalls(sources: MeasuredCall[][]) {
  const identities = callIdentities(sources)
  const calls: MeasuredCall[] = []
  const byStep = new Map<number, MeasuredCall[]>()
  const byIdentity = new Map<Set<string>, MeasuredCall>()
  for (const source of sources) {
    const matchOccurrence = calls.length ? indexOccurrences(calls) : undefined
    const used = new Set<MeasuredCall>()
    const readings = source.map((call) => {
      const identity = call.ids.map((id) => identities.get(id)).find((group) => group !== undefined)
      const step = call.stepIndex === undefined ? null : byStep.get(call.stepIndex)
      const priority = identity && byIdentity.has(identity) ? 0 : step || identity ? 1 : 2
      return { call, identity, priority }
    })
    // Reserve explicit identities and steps before matching anonymous occurrences from this source.
    readings.sort(
      (a, b) =>
        a.priority - b.priority ||
        (a.call.timestamp < b.call.timestamp ? -1 : a.call.timestamp > b.call.timestamp ? 1 : 0)
    )
    for (const { call, identity } of readings) {
      let existing = identity && byIdentity.get(identity)
      const idx = call.stepIndex
      if (!existing && idx !== undefined) {
        const step = byStep.get(idx)
        existing = step?.find(
          (other) => compatibleReading(other, call) && sameStepMeter(other, call)
        )
      }
      existing ??= matchOccurrence?.(call, used)
      if (!existing) {
        existing = { ...call, ids: [...(identity ?? [])] }
        calls.push(existing)
      } else {
        // A transcript summary can precede its cached SQLite breakdown after a read failure.
        if (call.aggregateMeter && sameMeter(call.aggregateMeter, existing)) {
          Object.assign(existing, meterValues(call))
          existing.aggregateMeter = call.aggregateMeter
        }
        fillReasoning(existing, call)
        existing.model ??= call.model
        existing.stepIndex ??= idx
        existing.retryOfStep ??= call.retryOfStep
        if (existing.fileTimestamp && !call.fileTimestamp) {
          existing.timestamp = call.timestamp
          delete existing.fileTimestamp
        }
        if (identity && !existing.ids.length) {
          existing.ids = [...identity]
        }
      }
      used.add(existing)
      if (identity) {
        byIdentity.set(identity, existing)
      }
      if (idx !== undefined && existing.stepIndex === idx) {
        const step = byStep.get(idx)
        if (!step) {
          byStep.set(idx, [existing])
        } else if (!step.includes(existing)) {
          step.push(existing)
        }
      }
    }
  }
  return calls
}
