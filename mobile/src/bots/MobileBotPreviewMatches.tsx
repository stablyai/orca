// A bot row's preview with the words a search matched in bold.
import { Text } from 'react-native'
import {
  splitBotSearchText,
  startsUnspacedBotSearchWord,
  type BotSearchRange
} from '../../../src/shared/bots/sidebar/bot-sidebar-search'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

const WORD_CHAR = /[\p{L}\p{N}]/u
const HANGUL = /\p{Script=Hangul}/u

/** A search's matches that start a word, drawn bold within the line, keyed by where each starts;
 *  a match inside a word stays plain, as half a word in bold reads as a typo. */
export function BoldMatches({ text, ranges }: { text: string; ranges: readonly BotSearchRange[] }) {
  const styles = useThemedStyles(stylesSheet)
  const parts = splitBotSearchText(
    text,
    ranges.filter(({ start }) => {
      const previous = text.charAt(start - 1)
      return (
        !WORD_CHAR.test(previous) ||
        startsUnspacedBotSearchWord(previous) ||
        startsUnspacedBotSearchWord(text.slice(start, start + 2)) ||
        HANGUL.test(text.charAt(start))
      )
    })
  )
  const starts = parts.map((_, at) =>
    parts.slice(0, at).reduce((length, part) => length + part.text.length, 0)
  )
  return (
    <>
      {parts.map((part, at) =>
        part.marked ? (
          <Text key={starts[at]} style={styles.previewMatch}>
            {part.text}
          </Text>
        ) : (
          part.text
        )
      )}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  previewMatch: { fontWeight: '600', color: colors.textPrimary }
}))
