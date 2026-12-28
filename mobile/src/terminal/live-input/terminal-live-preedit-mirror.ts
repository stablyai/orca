import { isAndroidUserAgent } from '../../platform/text-input/live-input-composing-range'

// Unreported preedit may settle on timeout and be corrected later; explicitly reported composition must never time out.
export const TERMINAL_LIVE_HELD_PREEDIT_COMMIT_DELAY_MS = 300

const TERMINAL_DEL_BYTE = '\x7f'
const LAST_ASCII_CODE_POINT = 0x7f

export type TerminalLiveMirrorStep = {
  readonly eraseCount: number
  readonly appendText: string
  readonly nextSentText: string
  readonly heldText: string
}

function isTerminalLiveConjoiningJamo(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x11ff) ||
    (codePoint >= 0xa960 && codePoint <= 0xa97c) ||
    (codePoint >= 0xd7b0 && codePoint <= 0xd7c6) ||
    (codePoint >= 0xd7cb && codePoint <= 0xd7fb)
  )
}

function isHangulSyllable(value: string): boolean {
  const code = value.charCodeAt(0)
  return code >= 0xac00 && code <= 0xd7a3
}

function heldTrailingConjoiningJamoLength(
  fieldCodePoints: readonly string[],
  stableLength: number
): number {
  let held = 0
  while (
    held < fieldCodePoints.length - stableLength &&
    isTerminalLiveConjoiningJamo(
      fieldCodePoints[fieldCodePoints.length - 1 - held]?.codePointAt(0) ?? 0
    )
  ) {
    held += 1
  }
  return held
}

// Reported marked-text ranges define preedit, including ASCII; the one script rule is trailing conjoining jamo,
// which iOS 10-Key rewrites without marked text.
// Without ranges, hold trailing non-ASCII text and echo ASCII immediately.
function heldPreeditLength(
  fieldCodePoints: readonly string[],
  stableLength: number,
  composing: boolean | undefined
): number {
  const pendingLength = fieldCodePoints.length - stableLength
  if (composing !== undefined) {
    return composing
      ? pendingLength
      : heldTrailingConjoiningJamoLength(fieldCodePoints, stableLength)
  }
  // Android composes whole words. Release one syllable as the next forms, keeping bulk inserts intact for paste framing.
  if (
    pendingLength === 2 &&
    isHangulSyllable(fieldCodePoints[stableLength]) &&
    isHangulSyllable(fieldCodePoints[stableLength + 1]) &&
    isAndroidUserAgent()
  ) {
    return 1
  }
  let held = 0
  while (
    held < pendingLength &&
    (fieldCodePoints[fieldCodePoints.length - 1 - held]?.codePointAt(0) ?? 0) >
      LAST_ASCII_CODE_POINT
  ) {
    held += 1
  }
  return held
}

function commonPrefixLength(left: readonly string[], right: readonly string[]): number {
  let length = 0
  while (length < left.length && length < right.length && left[length] === right[length]) {
    length += 1
  }
  return length
}

export function computeTerminalLiveMirrorStep(
  sentText: string,
  fieldText: string,
  options: { readonly commitHeld: boolean; readonly composing?: boolean }
): TerminalLiveMirrorStep {
  const fieldCodePoints = Array.from(fieldText)
  const sentCodePoints = Array.from(sentText)
  const stableLength = commonPrefixLength(sentCodePoints, fieldCodePoints)
  const heldLength = options.commitHeld
    ? 0
    : heldPreeditLength(fieldCodePoints, stableLength, options.composing)
  const targetCodePoints = fieldCodePoints.slice(0, fieldCodePoints.length - heldLength)
  const keptLength = Math.min(stableLength, targetCodePoints.length)

  return {
    eraseCount: sentCodePoints.length - keptLength,
    appendText: targetCodePoints.slice(keptLength).join(''),
    nextSentText: targetCodePoints.join(''),
    heldText: fieldCodePoints.slice(fieldCodePoints.length - heldLength).join('')
  }
}

export function buildTerminalLiveMirrorPayload(step: TerminalLiveMirrorStep): string {
  return TERMINAL_DEL_BYTE.repeat(step.eraseCount) + step.appendText
}
