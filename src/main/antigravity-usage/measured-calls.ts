import { mergeMeasuredCalls, meterKey } from './merge-measured-calls'
import { child, fields, numberAt, textAt, type Fields } from './usage-protobuf'

export type MeasuredCall = {
  ids: string[]
  timestamp: string
  stepIndex?: number
  retryOfStep?: number
  aggregateMeter?: string
  fileTimestamp?: true
  model: string | null
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  totalTokens: number
}

export type StepRetryIndex = Map<string, { step: MeasuredCall; retry: MeasuredCall } | null>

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
    totalTokens
  }
}

function timestamp(message: Fields, fallback: string): string {
  const seconds = numberAt(message, 1)
  const nanos = numberAt(message, 2)
  return seconds > 0 && seconds < 253402300800 && nanos < 1e9
    ? new Date(seconds * 1000 + Math.floor(nanos / 1e6)).toISOString()
    : fallback
}

export function decodeCalls(
  bytes: Uint8Array,
  generation: boolean,
  fallback: string,
  stepIndex?: number,
  stepForRetry?: StepRetryIndex
): MeasuredCall[] {
  const root = fields(bytes)
  const data = generation ? child(root, 1) : root
  const modelFields = generation ? data : child(data, 24)
  const model =
    textAt(modelFields, generation ? 19 : 12) ?? textAt(modelFields, generation ? 21 : 8)
  const at = generation
    ? timestamp(child(child(data, 9), 4), fallback)
    : timestamp(child(data, 8), timestamp(child(data, 1), fallback))
  const reading = (message: Fields) => {
    const call = usage(message, model, at)
    if (call && at === fallback) {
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
  const attempts = mergeMeasuredCalls([readings])
  if (stepIndex !== undefined) {
    for (const attempt of attempts) {
      attempt.retryOfStep = stepIndex
    }
  }
  if (!primary) {
    return attempts
  }
  if (!attempts.length) {
    return [primary]
  }
  const buckets = [
    'inputTokens',
    'cachedInputTokens',
    'outputTokens',
    'reasoningOutputTokens'
  ] as const
  const sameReading = (call: MeasuredCall) => buckets.every((key) => call[key] === primary[key])
  const sameId = (call: MeasuredCall) => {
    const response = call.ids.find((id) => id.startsWith('11:'))
    if (response && primary.ids.some((id) => id.startsWith('11:'))) {
      return primary.ids.includes(response)
    }
    return call.ids.some((id) => primary.ids.includes(id))
  }
  const repeated = attempts.find(sameId)
  if (
    generation &&
    buckets.every((key) => attempts.reduce((sum, call) => sum + call[key], 0) === primary[key])
  ) {
    const owner = repeated ?? attempts.at(-1)!
    if (attempts.length === 1 && !repeated) {
      const successId = primary.ids.find((id) => id.startsWith('11:'))
      const retryId = owner.ids.find((id) => id.startsWith('11:'))
      const evidence = retryId && stepForRetry?.get(retryId)
      // A step can meter two distinct responses identically.
      if (
        successId &&
        evidence &&
        evidence.step.ids.includes(successId) &&
        sameReading(evidence.step) &&
        sameReading(evidence.retry)
      ) {
        return [primary, owner]
      }
    }
    owner.ids = [...new Set([...owner.ids, ...primary.ids])]
    if (attempts.length > 1) {
      owner.aggregateMeter = meterKey(primary)
    }
    return attempts
  }
  if (generation && repeated && !sameReading(repeated)) {
    // A summary can reuse the successful response ID even with an incomplete attempt list.
    return [
      { ...primary, ids: [...new Set([...primary.ids, ...attempts.flatMap((call) => call.ids)])] }
    ]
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
  if (!generation && stepForRetry) {
    for (const attempt of separate) {
      const evidence = { step: primary, retry: attempt }
      for (const id of attempt.ids) {
        const previous = stepForRetry.get(id)
        stepForRetry.set(
          id,
          previous === undefined || (previous && sameId(previous.step)) ? evidence : null
        )
      }
    }
  }
  if (generation && !duplicate) {
    const successfulStep = attempts
      .flatMap((call) => call.ids)
      .map((id) => stepForRetry?.get(id)?.step)
      .find((step) => step && sameReading(step))
    if (successfulStep) {
      primary.ids = [...new Set([...primary.ids, ...successfulStep.ids])]
      primary.stepIndex = successfulStep.stepIndex
      return [primary, ...separate]
    }
  }
  if (
    generation &&
    !duplicate &&
    !buckets.some((key) => attempts.reduce((sum, call) => sum + call[key], 0) > primary[key])
  ) {
    // An incomplete breakdown cannot establish which part of the summary a retry represents.
    return [
      { ...primary, ids: [...new Set([...primary.ids, ...attempts.flatMap((call) => call.ids)])] }
    ]
  }
  return [primary, ...separate]
}
