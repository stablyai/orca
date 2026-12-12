export type Meter = {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  reasoningUnknown?: true
  totalTokens: number
}

export function sumMeters(calls: Meter[]): Meter {
  const sum: Meter = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0
  }
  for (const call of calls) {
    sum.inputTokens += call.inputTokens
    sum.cachedInputTokens += call.cachedInputTokens
    sum.outputTokens += call.outputTokens
    sum.reasoningOutputTokens += call.reasoningOutputTokens
    sum.totalTokens += call.totalTokens
    if (call.reasoningUnknown) {
      sum.reasoningUnknown = true
    }
  }
  return sum
}

export function remainingMeter(total: Meter, covered: Meter): Meter | null {
  const inputTokens = total.inputTokens - covered.inputTokens
  const cachedInputTokens = total.cachedInputTokens - covered.cachedInputTokens
  const outputTokens = total.outputTokens - covered.outputTokens
  const reasoningUnknown = total.reasoningUnknown || covered.reasoningUnknown
  const reasoningOutputTokens = reasoningUnknown
    ? 0
    : total.reasoningOutputTokens - covered.reasoningOutputTokens
  if (
    cachedInputTokens < 0 ||
    inputTokens < cachedInputTokens ||
    reasoningOutputTokens < 0 ||
    outputTokens < reasoningOutputTokens ||
    inputTokens + outputTokens === 0
  ) {
    return null
  }
  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens,
    ...(reasoningUnknown && outputTokens ? { reasoningUnknown: true as const } : {}),
    totalTokens: inputTokens + outputTokens
  }
}

export function sharedMeterKey(call: Meter): string {
  return `${call.inputTokens}/${call.cachedInputTokens}/${call.outputTokens}`
}

export function meterKey(call: Meter): string {
  return `${sharedMeterKey(call)}/${call.reasoningUnknown ? '?' : call.reasoningOutputTokens}`
}

export function sameMeter(left: Meter, right: Meter): boolean {
  return (
    left.inputTokens === right.inputTokens &&
    left.cachedInputTokens === right.cachedInputTokens &&
    left.outputTokens === right.outputTokens &&
    (left.reasoningUnknown ||
      right.reasoningUnknown ||
      left.reasoningOutputTokens === right.reasoningOutputTokens)
  )
}

export function fillReasoning(target: Meter, source: Meter) {
  if (target.reasoningUnknown && !source.reasoningUnknown && sameMeter(target, source)) {
    target.reasoningOutputTokens = source.reasoningOutputTokens
    delete target.reasoningUnknown
  }
}

export function meterValues(call: Meter): Meter {
  const {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens,
    reasoningUnknown,
    totalTokens
  } = call
  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    reasoningOutputTokens,
    reasoningUnknown,
    totalTokens
  }
}
