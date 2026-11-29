import { Text, type LayoutChangeEvent } from 'react-native'
import { useThemedStyles } from '../../../theme/themed-styles'
import type { PhoneBarWord } from './phone-bar-delete-fit'
import { terminalDockStylesSheet } from './terminal-dock-styles'

// Each phone bar word at its full width, unseen and unread, to tell whether ⌫ fits beside them.
export function PhoneBarWordMeasures({
  words,
  onWordLayout
}: {
  words: Readonly<Record<PhoneBarWord, string>>
  onWordLayout: (word: PhoneBarWord) => (event: LayoutChangeEvent) => void
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  return (['paste', 'enter', 'more'] as const).map((word) => (
    <Text
      key={word}
      style={[styles.phoneBarLabel, styles.phoneBarMeasure]}
      numberOfLines={1}
      onLayout={onWordLayout(word)}
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {words[word]}
    </Text>
  ))
}
