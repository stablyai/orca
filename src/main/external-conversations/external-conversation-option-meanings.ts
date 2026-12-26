import type { PendingPromptOption } from '#shared/agent-status/contracts/agent-pending-prompt'
import { CONNECTOR_PROMPT_LIMITS } from '#shared/connector-prompt-contract'
import { clipAtWord } from '#shared/text/surrogate-safe-text-slice'

type Described = Pick<PendingPromptOption, 'label' | 'description'>

/** One line per option saying what it means, each cut to `room`; none when no option says, unless
 *  the lines are `numbered` to be answered by number. */
export function optionMeanings(
  options: readonly Described[],
  room: number,
  numbered = false
): string[] {
  const meanings = options.map(({ description = '' }) =>
    room ? clipAtWord(description, room) : ''
  )
  return numbered || meanings.some(Boolean)
    ? options.map(({ label }, i) => {
        const mark = numbered ? `${i + 1}.` : '\u2022'
        return `${mark} ${label}${meanings[i] ? `: ${meanings[i]}` : ''}`
      })
    : []
}

/** `write` with the longest meanings that fit a card, so they never push out a question or a label. */
export function fitOptionMeanings(write: (room: number) => string): string {
  for (let room = 1024; room >= 16; room /= 2) {
    const text = write(room)
    if (Buffer.byteLength(text) <= CONNECTOR_PROMPT_LIMITS.maxTextBytes) {
      return text
    }
  }
  return write(0)
}
