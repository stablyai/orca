import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'

const LINE_BREAK = /\r\n?|\n/g

// What the control keeps: a one-line field takes a space per break, as a native paste gives.
export function toStoredLineBreaks(
  target: HTMLInputElement | HTMLTextAreaElement,
  text: string
): string {
  return text.replace(LINE_BREAK, target.type === 'textarea' ? '\n' : ' ')
}

// Programmatic setRangeText bypasses the native maxLength check, so clamp what we insert.
export function clampToMaxLength(
  target: HTMLInputElement | HTMLTextAreaElement,
  text: string,
  selectionLength: number
): string {
  if (target.maxLength < 0) {
    return text
  }
  const available = Math.max(0, target.maxLength - (target.value.length - selectionLength))
  // Count what is stored; CRLF becomes one character, so twice the room is enough source.
  const bounded = toStoredLineBreaks(target, text.slice(0, available * 2))
  return sliceAtCodeUnitLimit(bounded, available)
}
