import { mergeMeasuredCalls } from './merge-measured-calls'
import {
  fillReasoning,
  meterValues,
  remainingMeter,
  sameMeter,
  sumMeters,
  type Meter
} from './token-meter'
import { child, fields, numberAt, textAt, type Fields } from './usage-protobuf'

export type MeasuredCall = Meter & {
  ids: string[]
  timestamp: string
  stepIndex?: number
  retryOfStep?: number
  generation?: true
  attempts?: MeasuredCall[]
  aggregateMeter?: Meter
  coveredBy?: Meter
  previousMeter?: Meter
  fileTimestamp?: true
  model: string | null
}

type StepEvidence = {
  responses: Map<string, MeasuredCall[]>
  primaryByRetry: Map<string, MeasuredCall | null>
}

function responseId(call: MeasuredCall) {
  return call.ids.find((id) => id.startsWith('11:'))
}

function usage(message: Fields, model: string | null, timestamp: string): MeasuredCall | null {
  const cachedInputTokens = numberAt(message, 5)
  const inputTokens = numberAt(message, 2) + numberAt(message, 4) + cachedInputTokens
  const reasoningOutputTokens = numberAt(message, 9)
  const outputTokens = numberAt(message, 3) || reasoningOutputTokens + numberAt(message, 10)
  const totalTokens = inputTokens + outputTokens
  if (!Number.isSafeInteger(totalTokens) || totalTokens === 0) {
    return null
  }
  const ids = [11, 12, 7].flatMap((key) => {
    const id = textAt(message, key)
    return id ? [`${key}:${id}`] : []
  })
  return {
    ids,
    model,
    timestamp,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens: Math.min(outputTokens, reasoningOutputTokens),
    ...(outputTokens && !message.has(9) ? { reasoningUnknown: true as const } : {}),
    totalTokens
  }
}

function timestamp(message: Fields): string | null {
  const seconds = numberAt(message, 1)
  const nanos = numberAt(message, 2)
  return seconds > 0 && seconds < 253402300800 && nanos < 1e9
    ? new Date(seconds * 1000 + Math.floor(nanos / 1e6)).toISOString()
    : null
}

export function decodeCalls(
  bytes: Uint8Array,
  generation: boolean,
  fallback: string,
  stepIndex?: number
): MeasuredCall[] {
  const root = fields(bytes)
  const data = generation ? child(root, 1) : root
  const modelFields = generation ? data : child(data, 24)
  const model =
    textAt(modelFields, generation ? 19 : 12) ?? textAt(modelFields, generation ? 21 : 8)
  const at = generation
    ? timestamp(child(child(data, 9), 4))
    : (timestamp(child(data, 8)) ?? timestamp(child(data, 1)))
  const reading = (message: Fields) => {
    const call = usage(message, model, at ?? fallback)
    if (call && at === null) {
      call.fileTimestamp = true
    }
    return call
  }
  const primary = reading(child(data, generation ? 4 : 9))
  if (primary && stepIndex !== undefined) {
    primary.stepIndex = stepIndex
  }
  const readings: MeasuredCall[] = []
  for (const entry of data.get(generation ? 17 : 28) ?? []) {
    if (entry instanceof Uint8Array) {
      const attempt = reading(child(fields(entry), 2))
      if (attempt) {
        readings.push(attempt)
      }
    }
  }
  const attempts = readings.length > 1 ? mergeMeasuredCalls([readings]) : readings
  if (stepIndex !== undefined) {
    for (const attempt of attempts) {
      attempt.retryOfStep = stepIndex
    }
  }
  const calls = primary ? [primary] : attempts
  if (primary && attempts.length) {
    primary.attempts = attempts
  }
  if (generation) {
    for (const call of calls) {
      call.generation = true
    }
  }
  return calls
}

function sameId(left: MeasuredCall, right: MeasuredCall) {
  const response = responseId(left)
  if (response && responseId(right)) {
    return right.ids.includes(response)
  }
  return left.ids.some((id) => right.ids.includes(id))
}

function resolveRow(row: MeasuredCall, evidence: StepEvidence): MeasuredCall[] {
  if (!row.attempts) {
    return [row]
  }
  const { generation, attempts, ...primary } = row
  const sum = sumMeters(attempts)
  const sameReading = (call: MeasuredCall) => sameMeter(call, primary)
  const matches = (call: MeasuredCall) => sameId(call, primary)
  const repeated = attempts.find(matches)
  // A summary can reuse the successful response ID with the sum of several meters.
  if (generation && !repeated) {
    const measured = (call: MeasuredCall) => {
      const id = responseId(call)
      return id && evidence.responses.get(id)?.some((step) => sameMeter(step, call))
    }
    if (measured(primary) && attempts.some(measured)) {
      return [primary, ...attempts]
    }
  }
  if (
    generation &&
    sameMeter(primary, sum) &&
    (primary.reasoningUnknown || primary.reasoningOutputTokens === sum.reasoningOutputTokens)
  ) {
    // Repeated summaries may list the same attempts in a different order.
    const owner =
      repeated ?? attempts.reduce((a, b) => ((a.ids[0] ?? '') < (b.ids[0] ?? '') ? a : b))
    return attempts.map((attempt) =>
      attempt === owner
        ? {
            ...owner,
            ids: [...new Set([...owner.ids, ...primary.ids])],
            aggregateMeter: primary
          }
        : { ...attempt, coveredBy: primary }
    )
  }

  const duplicate =
    repeated ??
    attempts.find(
      (call) =>
        (!primary.ids.length ||
          !call.ids.length ||
          (generation &&
            !(
              primary.ids.some((id) => id.startsWith('11:')) &&
              call.ids.some((id) => id.startsWith('11:'))
            ))) &&
        sameReading(call)
    )
  if (duplicate) {
    primary.ids = [...new Set([...primary.ids, ...duplicate.ids])]
    fillReasoning(primary, duplicate)
  }
  const separate = attempts.filter((call) => call !== duplicate)
  if (!generation) {
    for (const attempt of separate) {
      for (const id of attempt.ids) {
        const previous = evidence.primaryByRetry.get(id)
        evidence.primaryByRetry.set(
          id,
          previous === undefined || (previous && matches(previous)) ? primary : null
        )
      }
    }
  }
  if (generation && !duplicate) {
    const successfulStep = attempts
      .flatMap((call) => call.ids)
      .map((id) => evidence.primaryByRetry.get(id))
      .find((step) => step && sameReading(step))
    if (successfulStep) {
      primary.ids = [...new Set([...primary.ids, ...successfulStep.ids])]
      primary.stepIndex = successfulStep.stepIndex
      return [primary, ...separate]
    }
  }
  if (
    generation &&
    ((repeated && !sameReading(repeated)) ||
      (!duplicate &&
        sum.inputTokens <= primary.inputTokens &&
        sum.cachedInputTokens <= primary.cachedInputTokens &&
        sum.outputTokens <= primary.outputTokens &&
        (primary.reasoningUnknown || sum.reasoningOutputTokens <= primary.reasoningOutputTokens)))
  ) {
    // An incomplete breakdown cannot establish which part of the summary a retry represents.
    return [
      { ...primary, ids: [...new Set([...primary.ids, ...attempts.flatMap((call) => call.ids)])] }
    ]
  }
  return [primary, ...separate]
}

function applyRevisions(calls: MeasuredCall[], changes: Map<number, MeasuredCall>) {
  const covered = Map.groupBy(calls, (call) => call.coveredBy)
  const replaced = new Map<Meter, Meter | null>()
  const revised = calls.map((call) => {
    const revision = call.stepIndex === undefined ? undefined : changes.get(call.stepIndex)
    if (!revision?.previousMeter) {
      return call
    }
    const aggregate = call.aggregateMeter
    if (aggregate && sameMeter(aggregate, revision.previousMeter)) {
      const retries = covered.get(aggregate) ?? []
      const remainder = remainingMeter(revision, sumMeters(retries))
      if (remainder) {
        const total = meterValues(revision)
        replaced.set(aggregate, total)
        return { ...call, ...meterValues(remainder), aggregateMeter: total }
      }
      // A smaller correction can invalidate the split. Keep its identities on the verified total.
      replaced.set(aggregate, null)
      const ids = new Set([...call.ids, ...retries.flatMap((retry) => retry.ids)])
      return { ...call, ...meterValues(revision), ids: [...ids], aggregateMeter: undefined }
    }
    return sameMeter(call, revision.previousMeter) ? { ...call, ...meterValues(revision) } : call
  })
  return revised.flatMap((call) => {
    const total = call.coveredBy && replaced.get(call.coveredBy)
    if (total === null) {
      return []
    }
    return total ? [{ ...call, coveredBy: total }] : [call]
  })
}

// Delay summary reconciliation until steps from every database and transcript are available.
export function mergeConversationCalls(
  sources: MeasuredCall[][],
  revisions?: Map<MeasuredCall[], Map<number, MeasuredCall>>
) {
  const evidence: StepEvidence = { responses: new Map(), primaryByRetry: new Map() }
  const layers = sources.map((source) => {
    const steps: MeasuredCall[] = []
    const generations: MeasuredCall[] = []
    for (const row of source) {
      if (row.generation) {
        generations.push(row)
        continue
      }
      for (const call of resolveRow(row, evidence)) {
        const id = responseId(call)
        if (id) {
          const readings = evidence.responses.get(id) ?? []
          readings.push(call)
          evidence.responses.set(id, readings)
        }
        steps.push(call)
      }
    }
    return { source, steps, generations }
  })
  const resolved = layers.map(({ source, steps, generations }) => {
    const calls = generations.length
      ? mergeMeasuredCalls([generations.flatMap((row) => resolveRow(row, evidence)), steps])
      : steps
    // Summaries need the original step meters to distinguish retries from aliases.
    const changes = revisions?.get(source)
    return changes ? applyRevisions(calls, changes) : calls
  })
  return mergeMeasuredCalls(resolved)
}
