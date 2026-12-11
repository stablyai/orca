// One-line person title for bot rows: only the name shortens while its standing label stays whole;
// when a sentence tail follows, the tail gives way first and at least 25pt of the name stays.
import { Text, View } from 'react-native'
import { type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

export function MobileBotPersonTitle({
  name,
  label,
  tail,
  emphasis
}: {
  name: string
  label?: string
  tail?: string
  emphasis?: 'content'
}) {
  const styles = useThemedStyles(stylesSheet)
  const textStyle = emphasis === 'content' ? [styles.title, styles.titleContent] : styles.title
  return (
    <View style={styles.row}>
      <Text style={[textStyle, styles.shrinks, tail ? styles.kept : undefined]} numberOfLines={1}>
        {name}
      </Text>
      {label ? (
        <Text style={[textStyle, styles.suffix]} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
      {tail ? (
        <Text style={[textStyle, styles.tail]} numberOfLines={1}>
          {tail}
        </Text>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: { flexDirection: 'row', minWidth: 0 },
  title: { ...type.rowTitle, fontWeight: '400', color: colors.textPrimary },
  titleContent: { fontWeight: '500' },
  shrinks: { flexShrink: 1 },
  suffix: { flexShrink: 0 },
  tail: { flexShrink: 1000, minWidth: 0 },
  kept: { minWidth: 25 }
}))
