import type { MeasuredCall } from './measured-calls'
import { meterKey, sameMeter, sharedMeterKey, type Meter } from './token-meter'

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

type MeterKey = (meter: Meter) => string

// Prefer the same model, then try records whose model was omitted.
function indexAnonymous(calls: MeasuredCall[], key: MeterKey) {
  const byMeter = Map.groupBy(calls, key)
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
function indexOccurrences(calls: MeasuredCall[], key: MeterKey) {
  const timed = Map.groupBy(
    calls
      .filter((call) => !call.fileTimestamp)
      .flatMap((call) => {
        const time = Date.parse(call.timestamp)
        const meter = key(call)
        const rows = [{ call, time, meter }]
        if (call.aggregateMeter && key(call.aggregateMeter) !== meter) {
          rows.push({ call, time, meter: key(call.aggregateMeter) })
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
  const allAnonymous = indexAnonymous(anonymous, key)
  const fileDated = indexAnonymous(
    anonymous.filter((call) => call.fileTimestamp),
    key
  )

  return (call: MeasuredCall, used: Set<MeasuredCall>, meter = key(call)) => {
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

export function matchStep(
  step: MeasuredCall[] | undefined,
  call: MeasuredCall,
  used?: Set<MeasuredCall>
) {
  return step?.find(
    (other) => !used?.has(other) && compatibleReading(other, call) && sameStepMeter(other, call)
  )
}

type Reading = {
  call: MeasuredCall
  step: MeasuredCall[] | undefined
  match: MeasuredCall | undefined
}

// Reserve matches across the whole layer before filling in any missing reasoning.
export function reserveOccurrences(calls: MeasuredCall[], readings: Reading[]) {
  if (!calls.length) {
    return
  }
  const used = new Set(readings.flatMap(({ match }) => (match ? [match] : [])))
  for (const reading of readings) {
    if (!reading.match && reading.step) {
      reading.match = matchStep(reading.step, reading.call, used)
      if (reading.match) {
        used.add(reading.match)
      }
    }
  }
  const reserve = (batch: Reading[], candidates: MeasuredCall[], key: MeterKey) => {
    if (!batch.length || !candidates.length) {
      return
    }
    const find = indexOccurrences(candidates, key)
    for (const reading of batch) {
      const { call } = reading
      const match =
        find(call, used) ?? (call.aggregateMeter && find(call, used, key(call.aggregateMeter)))
      if (match) {
        reading.match = match
        used.add(match)
      }
    }
  }
  const unmatched = readings.filter(({ match }) => !match)
  if (!unmatched.length) {
    return
  }
  const known = unmatched.filter(({ call }) => !call.reasoningUnknown)
  const available = calls.filter((call) => !used.has(call))
  reserve(known, available, meterKey)
  // Pair remaining known counts with omissions before pairing two omissions.
  const unmatchedKnown = known.filter(({ match }) => !match)
  if (unmatchedKnown.length) {
    reserve(
      unmatchedKnown,
      available.filter(
        (call) =>
          !used.has(call) && (call.reasoningUnknown || call.aggregateMeter?.reasoningUnknown)
      ),
      sharedMeterKey
    )
  }
  const unknown = unmatched.filter(({ call }) => call.reasoningUnknown)
  if (unknown.length) {
    reserve(
      unknown,
      available.filter((call) => !used.has(call)),
      sharedMeterKey
    )
  }
}
