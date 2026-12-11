import type { MeasuredCall } from './measured-calls'

export function meterKey(call: MeasuredCall): string {
  return [
    call.inputTokens,
    call.cachedInputTokens,
    call.outputTokens,
    call.reasoningOutputTokens
  ].join('/')
}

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

function sameAnonymousReading(left: MeasuredCall, right: MeasuredCall): boolean {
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
  if ((left.retryOfStep !== undefined) !== (right.retryOfStep !== undefined)) {
    return false
  }
  if (left.fileTimestamp || right.fileTimestamp) {
    return !left.ids.length && !right.ids.length
  }
  return Math.abs(Date.parse(left.timestamp) - Date.parse(right.timestamp)) <= 5_000
}

export function mergeMeasuredCalls(layers: Iterable<Iterable<MeasuredCall>>): MeasuredCall[] {
  const sources = Array.from(layers, (layer) => Array.from(layer))
  const identities = callIdentities(sources)
  const calls: MeasuredCall[] = []
  const byStep = new Map<number, MeasuredCall | null>()
  const byIdentity = new Map<Set<string>, MeasuredCall>()
  for (const source of sources) {
    const byMeter = new Map<string, MeasuredCall[]>()
    for (const call of calls) {
      const key = meterKey(call)
      const bucket = byMeter.get(key)
      if (bucket) {
        bucket.push(call)
      } else {
        byMeter.set(key, [call])
      }
    }
    const used = new Set<MeasuredCall>()
    const readings = source.map((call) => {
      const identity = call.ids.map((id) => identities.get(id)).find((group) => group !== undefined)
      const step = call.stepIndex === undefined ? null : byStep.get(call.stepIndex)
      const priority = identity && byIdentity.has(identity) ? 0 : step ? 1 : 2
      return { call, identity, priority }
    })
    // Reserve explicit identities and steps before matching anonymous occurrences from this source.
    for (const { call, identity } of readings.sort((a, b) => a.priority - b.priority)) {
      let existing = identity && byIdentity.get(identity)
      const idx = call.stepIndex
      if (!existing && idx !== undefined) {
        const step = byStep.get(idx)
        if (
          step &&
          (!identity || !step.ids.length) &&
          (!used.has(step) || meterKey(step) === meterKey(call))
        ) {
          existing = step
        }
      }
      if (!existing) {
        const candidates = byMeter.get(meterKey(call))
        const index =
          candidates?.findLastIndex(
            (candidate) => !used.has(candidate) && sameAnonymousReading(candidate, call)
          ) ?? -1
        if (candidates && index >= 0) {
          existing = candidates[index]
          candidates[index] = candidates.at(-1)!
          candidates.pop()
        }
      }
      if (!existing) {
        existing = { ...call, ids: [...(identity ?? [])] }
        calls.push(existing)
      } else {
        // A transcript summary can precede its cached SQLite breakdown after a read failure.
        if (call.aggregateMeter && call.aggregateMeter === meterKey(existing)) {
          existing.inputTokens = call.inputTokens
          existing.cachedInputTokens = call.cachedInputTokens
          existing.outputTokens = call.outputTokens
          existing.reasoningOutputTokens = call.reasoningOutputTokens
          existing.totalTokens = call.totalTokens
          existing.aggregateMeter = call.aggregateMeter
        }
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
        if (!byStep.has(idx)) {
          byStep.set(idx, existing)
        } else if (byStep.get(idx) !== existing) {
          byStep.set(idx, null)
        }
      }
    }
  }
  return calls
}
