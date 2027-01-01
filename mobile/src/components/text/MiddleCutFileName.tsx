import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native'
import { sliceAtGraphemeCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

// Room kept for the end of a long name: its extension and a few letters before it.
const NAME_END = 6

/** One line that cuts a long file name in the middle, so `a.test.ts` and `a.ts` stay apart (the page ignores ellipsizeMode). */
export function MiddleCutFileName({ name, style }: { name: string; style: StyleProp<TextStyle> }) {
  const dot = name.lastIndexOf('.')
  const keep = dot > 0 ? name.length - dot + NAME_END : NAME_END * 2
  if (name.length <= keep * 2) {
    return (
      <Text style={style} numberOfLines={1}>
        {name}
      </Text>
    )
  }
  let split = sliceAtGraphemeCodeUnitLimit(name, name.length - keep).length
  // A space at the edge of a piece is not drawn, so the cut moves into the word before it.
  while (split > 1 && /\s/.test(name.slice(split - 1, split + 1))) {
    split = sliceAtGraphemeCodeUnitLimit(name, split - 1).length
  }
  return (
    <View style={styles.name}>
      <Text style={[style, styles.nameStart]} numberOfLines={1}>
        {name.slice(0, split)}
      </Text>
      <Text style={[style, styles.nameEnd]} numberOfLines={1}>
        {name.slice(split)}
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
