export type Meter = {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
  reasoningUnknown?: true
  totalTokens: number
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
