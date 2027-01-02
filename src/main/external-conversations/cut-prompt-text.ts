// The one way an app cuts a prompt: nobody should answer one without knowing that words are missing.
import { sliceAtExactCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { capUtf8, openFence } from '../connector-cloud/connector-snapshot'

export const PROMPT_CUT_LINE = '\n… (truncated)'
export const UTF8 = { size: (text: string) => Buffer.byteLength(text), start: capUtf8 }
export const CODE_UNITS: typeof UTF8 = {
  size: (text) => text.length,
  start: sliceAtExactCodeUnitLimit
}

/** `words` with a code block they leave open closed. */
export const closeBlock = (words: string): string =>
  `${words}${openFence(words) && `\n${openFence(words)}`}`

/** The most words from the start of `text` that fit `max` once `shape` has put their fences on. */
export function fitPromptWords(text: string, max: number, shape = closeBlock, unit = UTF8): string {
  if (unit.size(shape(text)) <= max) {
    return shape(text)
  }
  // A fence stands twice, so a byte less of the words can save three.
  for (let room = max, over = 0; room > 0; room -= Math.ceil(over / 3)) {
    const shown = shape(unit.start(text, room).trimEnd())
    over = unit.size(shown) - max
    if (over <= 0) {
      return shown
    }
  }
  return ''
}

/** `text` within `max`, ending with the line once if words are missing. */
export function cutPromptText(text: string, max: number, unit = UTF8): string {
  const whole = unit.size(text) <= max ? text : text.trimEnd()
  if (unit.size(whole) <= max) {
    return whole
  }
  const room = max - unit.size(PROMPT_CUT_LINE)
  return room < 0 ? '' : `${fitPromptWords(whole, room, closeBlock, unit)}${PROMPT_CUT_LINE}`
}
