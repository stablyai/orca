import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

/** Never the computer's name, which comes from a list that nobody confirmed. */
export function UpdateNeededText({ style }: { style: StyleProp<TextStyle> }) {
  const t = useMobileTranslation()
  const parts = t('account.computers.updateNeeded', 'Computer missing? \nUpdate Orca on it.').split(
    '\n'
  )
  // iOS can't balance lines: where both parts don't fit on one, the second moves down whole.
  // The space between them is in the text, as Japanese and Chinese have none.
  return (
    <View
      accessible
      accessibilityLabel={parts.join('')}
      accessibilityLiveRegion="polite"
      style={styles.parts}
    >
      {parts.map((part) => (
        <Text key={part} style={style}>
          {part}
        </Text>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  parts: { flexDirection: 'row', flexWrap: 'wrap' }
})
