import type { MeasuredCall } from './measured-calls'
import { matchStep, reserveOccurrences } from './reading-matches'
import { fillReasoning, meterValues, sameMeter } from './token-meter'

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

export function mergeMeasuredCalls(sources: MeasuredCall[][]) {
  const identities = callIdentities(sources)
  const calls: MeasuredCall[] = []
  const byStep = new Map<number, MeasuredCall[]>()
  const byIdentity = new Map<Set<string>, MeasuredCall>()
  for (const source of sources) {
    const readings = source.map((call) => {
      const identity = call.ids.map((id) => identities.get(id)).find((group) => group !== undefined)
      const step = call.stepIndex === undefined ? undefined : byStep.get(call.stepIndex)
      const known = identity && byIdentity.get(identity)
      const priority = known ? 0 : step || identity ? 1 : 2
      return { call, identity, priority, step, match: known }
    })
    // Reserve explicit identities and steps before matching anonymous occurrences from this source.
    readings.sort(
      (a, b) =>
        a.priority - b.priority ||
        (a.call.timestamp < b.call.timestamp ? -1 : a.call.timestamp > b.call.timestamp ? 1 : 0)
    )
    const reserved = new Set<Set<string>>()
    reserveOccurrences(
      calls,
      readings.filter(({ identity }) => {
        if (!identity) {
          return true
        }
        if (reserved.has(identity)) {
          return false
        }
        reserved.add(identity)
        return true
      })
    )
    for (const { call, identity, match } of readings) {
      const idx = call.stepIndex
      let existing = (identity && byIdentity.get(identity)) ?? match
      if (!existing && idx !== undefined) {
        existing = matchStep(byStep.get(idx), call)
      }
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
