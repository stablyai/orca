import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native'
import { splitMiddleCutFileName } from './middle-cut-split'

/** One line that cuts a long file name in the middle, so `a.test.ts` and `a.ts` stay apart (the page ignores ellipsizeMode). */
export function MiddleCutFileName({ name, style }: { name: string; style: StyleProp<TextStyle> }) {
  const parts = splitMiddleCutFileName(name)
  if (!parts) {
    return (
      <Text style={style} numberOfLines={1}>
        {name}
      </Text>
    )
  }
  return (
    <View style={styles.name}>
      <Text style={[style, styles.nameStart]} numberOfLines={1}>
        {parts[0]}
      </Text>
      <Text style={[style, styles.nameEnd]} numberOfLines={1}>
        {parts[1]}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  name: {
    flexDirection: 'row',
    minWidth: 0
  },
  nameStart: {
    flexShrink: 1
  },
  nameEnd: {
    flexShrink: 0
  }
})
