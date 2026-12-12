import { mergeMeasuredCalls, meterKey } from './merge-measured-calls'
import { child, fields, numberAt, textAt, type Fields } from './usage-protobuf'

export type MeasuredCall = {
  ids: string[]
  timestamp: string
  stepIndex?: number
  retryOfStep?: number
  generation?: true
  attempts?: MeasuredCall[]
  aggregateMeter?: string
  reasoningUnknown?: true
  previousMeter?: string
  fileTimestamp?: true
  model: string | null
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

type StepEvidence = {
  meters: Set<string>
  primaryByRetry: Map<string, MeasuredCall | null>
}

function responseMeter(call: MeasuredCall): string | undefined {
  const response = call.ids.find((id) => id.startsWith('11:'))
  return response && `${meterKey(call)}:${response}`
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
  const response = left.ids.find((id) => id.startsWith('11:'))
  if (response && right.ids.some((id) => id.startsWith('11:'))) {
    return right.ids.includes(response)
  }
  return left.ids.some((id) => right.ids.includes(id))
}

function resolveRow(row: MeasuredCall, evidence: StepEvidence): MeasuredCall[] {
  if (!row.attempts) {
    return [row]
  }
  const { generation, attempts, ...primary } = row
  const buckets = [
    'inputTokens',
    'cachedInputTokens',
    'outputTokens',
    'reasoningOutputTokens'
  ] as const
  const sameReading = (call: MeasuredCall) => buckets.every((key) => call[key] === primary[key])
  const matches = (call: MeasuredCall) => sameId(call, primary)
  const repeated = attempts.find(matches)
  // A summary can reuse the successful response ID with the sum of several meters.
  if (generation && !repeated) {
    const measured = (call: MeasuredCall) => {
      const key = responseMeter(call)
      return key !== undefined && evidence.meters.has(key)
    }
    if (measured(primary) && attempts.some(measured)) {
      return [primary, ...attempts]
    }
  }
  if (
    generation &&
    buckets.every((key) => attempts.reduce((sum, call) => sum + call[key], 0) === primary[key])
  ) {
    // Repeated summaries may list the same attempts in a different order.
    const owner =
      repeated ?? attempts.reduce((a, b) => ((a.ids[0] ?? '') < (b.ids[0] ?? '') ? a : b))
    return attempts.map((attempt) =>
      attempt === owner
        ? {
            ...owner,
            ids: [...new Set([...owner.ids, ...primary.ids])],
            aggregateMeter: meterKey(primary)
          }
        : attempt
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
        !buckets.some((key) => attempts.reduce((sum, call) => sum + call[key], 0) > primary[key])))
  ) {
    // An incomplete breakdown cannot establish which part of the summary a retry represents.
    return [
      { ...primary, ids: [...new Set([...primary.ids, ...attempts.flatMap((call) => call.ids)])] }
    ]
  }
  return [primary, ...separate]
}

// Delay summary reconciliation until steps from every database and transcript are available.
export function mergeConversationCalls(
  sources: MeasuredCall[][],
  cachedDatabases?: Set<MeasuredCall[]>
) {
  const evidence: StepEvidence = { meters: new Set(), primaryByRetry: new Map() }
  const layers = sources.map((source) => {
    const steps: MeasuredCall[] = []
    const generations: MeasuredCall[] = []
    for (const row of source) {
      if (row.generation) {
        generations.push(row)
        continue
      }
      for (const call of resolveRow(row, evidence)) {
        const key = responseMeter(call)
        if (key) {
          evidence.meters.add(key)
        }
        steps.push(call)
      }
    }
    return { source, steps, generations }
  })
  const retained = new Set<MeasuredCall[]>()
  const resolved = layers.map(({ source, steps, generations }) => {
    const calls = generations.length
      ? mergeMeasuredCalls([generations.flatMap((row) => resolveRow(row, evidence)), steps])
      : steps
    if (cachedDatabases?.has(source)) {
      retained.add(calls)
    }
    return calls
  })
  return mergeMeasuredCalls(resolved, retained)
}
