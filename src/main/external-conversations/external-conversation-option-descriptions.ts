// What each option of an agent's question means, for chats whose buttons show only the labels.
import type { PendingPromptOption } from '../../shared/agent-status/contracts/agent-pending-prompt'
import { clipAtWord } from '../../shared/text/surrogate-safe-text-slice'

const LONGEST_DESCRIPTION = 2_048
const SHORTEST_DESCRIPTION = 16

/** One line per option, each description cut to `room` characters; '' when no option has one. */
export function describedOptions(
  options: readonly Pick<PendingPromptOption, 'label' | 'description'>[],
  room: number,
  escape: (text: string) => string = (text) => text,
  mark: (index: number) => string = () => '• '
): string {
  const meanings = options.map(({ description = '' }) =>
    room > 0 ? clipAtWord(description, room) : ''
  )
  return meanings.some(Boolean)
    ? options
        .map(({ label }, index) => {
          const meaning = meanings[index]
          return `${mark(index)}${escape(meaning ? `${label}: ${meaning}` : label)}`
        })
        .join('\n')
    : ''
}

/** `write` with the longest descriptions that fit; with no room for any, the text without them. */
export function fitOptionDescriptions(
  write: (room: number) => string,
  fits: (text: string) => boolean
): string {
  for (let room = LONGEST_DESCRIPTION; room >= SHORTEST_DESCRIPTION; room /= 2) {
    const text = write(room)
    if (fits(text)) {
      return text
    }
  }
  return write(0)
}
