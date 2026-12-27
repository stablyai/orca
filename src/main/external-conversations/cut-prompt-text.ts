// The one way an app cuts a prompt: nobody should answer one without knowing its end is missing.
export const OPEN_ORCA_FOR_REST = '… Open Orca for the rest.'
export const PROMPT_CUT_LINE = `\n${OPEN_ORCA_FOR_REST}`

const utf8Size = (text: string): number => Buffer.byteLength(text)

/** `text` within `max`, closing a code block the cut leaves open. Cutting again never doubles the line. */
export function cutPromptText(text: string, max: number, size = utf8Size): string {
  if (size(text) <= max) {
    return text
  }
  const fences = /`{3,}/g
  const longest = Math.max(0, ...(text.match(fences) ?? []).map((fence) => fence.length))
  let room = max - size(PROMPT_CUT_LINE) - (longest && longest + 1)
  let kept = ''
  for (const char of text) {
    room -= size(char)
    if (room < 0) {
      break
    }
    kept += char
  }
  kept = kept.trimEnd()
  const open = (kept.match(fences) ?? []).reduce(
    (fence, next) => (!fence ? next : next.length >= fence.length ? '' : fence),
    ''
  )
  return `${kept}${open && `\n${open}`}${PROMPT_CUT_LINE}`
}
