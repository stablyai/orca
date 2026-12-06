// A bot row's preview with the words a search matched in bold.
import {
  splitBotSearchText,
  type BotSearchRange
} from '../../../src/shared/bots/bot-sidebar-search'
import { Text } from '../ui/primitives'

const WORD_CHAR = /[\p{L}\p{N}]/u
// Scripts written without spaces, where any character can start a word.
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u

/** A search's matches that start a word, drawn bold within the line, keyed by where each starts;
 *  a match inside a word stays plain, as half a word in bold reads as a typo. */
export function BoldMatches({ text, ranges }: { text: string; ranges: readonly BotSearchRange[] }) {
  const parts = splitBotSearchText(
    text,
    ranges.filter(
      (range) =>
        range.start === 0 ||
        !WORD_CHAR.test(text.charAt(range.start - 1)) ||
        UNSPACED.test(text.charAt(range.start))
    )
  )
  const starts = parts.map((_, at) =>
    parts.slice(0, at).reduce((length, part) => length + part.text.length, 0)
  )
  return (
    <>
      {parts.map((part, at) =>
        part.marked ? (
          <Text key={starts[at]} className="font-semibold text-foreground">
            {part.text}
          </Text>
        ) : (
          part.text
        )
      )}
    </>
  )
}
