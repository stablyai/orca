import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'

// Bounds the line-break scan so a multi-MB paste into a short input cannot stall the renderer.
const SCAN_WINDOW_CODE_UNITS = 64 * 1024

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
  // Match value sanitizing before counting: a textarea turns CR/CRLF into LF, an input drops line breaks.
  const bounded =
    target.type === 'textarea'
      ? text.slice(0, available * 2).replace(/\r\n?/g, '\n')
      : stripLineBreaksUntilFull(text, available)
  return sliceAtCodeUnitLimit(bounded, available)
}

function stripLineBreaksUntilFull(text: string, limit: number): string {
  let kept = ''
  // Going one past the limit lets the caller see a surrogate pair split by a window.
  for (
    let index = 0;
    index < text.length && kept.length <= limit;
    index += SCAN_WINDOW_CODE_UNITS
  ) {
    kept += text.slice(index, index + SCAN_WINDOW_CODE_UNITS).replace(/[\r\n]+/g, '')
  }
  return kept
}
