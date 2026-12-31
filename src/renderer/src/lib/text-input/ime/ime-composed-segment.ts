import { textLeftAfterSubmission } from '#shared/native-chat/input/drafts/submitted-draft-text'
import { codePointWidthAt } from '#shared/text/surrogate-safe-text-slice'

/** The field when a composition started. */
export type ImeCompositionBase = { text: string; start: number; end: number }

/** How much of both ends of `text` the composition left alone. */
function untouchedEnds(
  { text, start, end }: ImeCompositionBase,
  settled: string
): { prefix: number; suffix: number } {
  // A cancelled composition replaced nothing, not even its selection.
  const tail = text.length - (settled === text ? start : end)
  if (
    settled.length >= start + tail &&
    settled.startsWith(text.slice(0, start)) &&
    settled.endsWith(text.slice(text.length - tail))
  ) {
    return { prefix: start, suffix: tail }
  }
  // An IME can reconvert text outside the selection.
  const limit = Math.min(text.length, settled.length)
  let prefix = 0
  while (prefix < limit && text[prefix] === settled[prefix]) {
    prefix += 1
  }
  // Two emoji can share a code unit; never cut between the halves.
  if (codePointWidthAt(text, prefix - 1) === 2 || codePointWidthAt(settled, prefix - 1) === 2) {
    prefix -= 1
  }
  let suffix = 0
  while (
    suffix < limit - prefix &&
    text[text.length - 1 - suffix] === settled[settled.length - 1 - suffix]
  ) {
    suffix += 1
  }
  if (
    codePointWidthAt(text, text.length - suffix - 1) === 2 ||
    codePointWidthAt(settled, settled.length - suffix - 1) === 2
  ) {
    suffix -= 1
  }
  return { prefix, suffix }
}

/** After a clear suppressed by IME, keep the composed text and whatever `base` held besides `submitted`. */
export function textLeftAfterImeClear(
  base: ImeCompositionBase,
  settled: string,
  submitted: string | null
): { value: string; caret: number } {
  const { text } = base
  const { prefix, suffix } = untouchedEnds(base, settled)
  const kept = submitted === null ? null : textLeftAfterSubmission(text, submitted)
  const { from, to } = kept ?? { from: 0, to: 0 }
  const typed =
    text.slice(from, Math.min(prefix, to)) + settled.slice(prefix, settled.length - suffix)
  return {
    value: typed + text.slice(Math.max(from, text.length - suffix), to),
    caret: typed.length
  }
}
