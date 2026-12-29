import { codePointWidthAt } from '#shared/text/surrogate-safe-text-slice'

/** Match outside the edit first. A new message can repeat characters from the submitted one. */
export function imeComposedSegment(
  { text, start, end, editEnd }: { text: string; start: number; end: number; editEnd: number },
  settled: string,
  submitted?: string | null
): { value: string; caret: number } {
  const base = submitted ?? text
  const limit = Math.min(base.length, settled.length)
  // Moving the caret back into a newly typed word does not make its tail part of the send.
  const untouched = text.length - (text.length > base.length ? Math.max(end, editEnd) : end)
  let suffix = 0
  while (
    suffix < untouched &&
    suffix < limit &&
    base[base.length - 1 - suffix] === settled[settled.length - 1 - suffix]
  ) {
    suffix += 1
  }
  if (codePointWidthAt(settled, settled.length - suffix - 1) === 2) {
    suffix--
  }
  let prefix = 0
  while (prefix < start && prefix < limit - suffix && base[prefix] === settled[prefix]) {
    prefix += 1
  }
  if (codePointWidthAt(settled, prefix - 1) === 2) {
    prefix--
  }
  const value = settled.slice(prefix, settled.length - suffix)
  const trailing = text.length - end - suffix
  return { value, caret: Math.max(0, value.length - trailing) }
}
