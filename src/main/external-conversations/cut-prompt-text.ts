// The one way an app cuts a prompt: nobody should answer one without knowing its end is missing.
export const OPEN_ORCA_FOR_REST = '… Open Orca for the rest.'
export const PROMPT_CUT_LINE = `\n${OPEN_ORCA_FOR_REST}`
const utf8Size = (text: string): number => Buffer.byteLength(text)

/** The start of `text` that fits, with no sign that it is one. */
export function promptStart(text: string, max: number, size = utf8Size): string {
  let used = 0
  let end = 0
  for (const char of text) {
    used += size(char)
    if (used > max) {
      break
    }
    end += char.length
  }
  return text.slice(0, end).trimEnd()
}

/** The fence of a code block `text` leaves open; backticks inside a line open or close none. */
function openFence(text: string): string {
  let open = ''
  for (const [, fence, rest] of text.matchAll(/^ {0,3}(`{3,})(.*)$/gm)) {
    if (open ? fence.length >= open.length && !rest.trim() : !rest.includes('`')) {
      open = open ? '' : fence
    }
  }
  return open
}

/** `text` within `max`, its code blocks closed. Cutting again never doubles the line. */
export function cutPromptText(text: string, max: number, size = utf8Size, end = PROMPT_CUT_LINE) {
  let shown = size(text) <= max ? text : text.trimEnd()
  if (size(shown) > max && size(end) > max) {
    return ''
  }
  for (let room = max - size(end); size(shown) > max; room -= Math.ceil((size(shown) - max) / 3)) {
    const kept = promptStart(text, room, size)
    const open = openFence(kept)
    shown = `${kept}${open && `\n${open}`}${end}`
  }
  return shown
}
