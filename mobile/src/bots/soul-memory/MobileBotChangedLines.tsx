// Lines of a bot's soul or memory that went and came, as the desktop draws them.
import { Text, View } from 'react-native'
import { concentricRadius, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

const SIGN = { old: '−', new: '+' } as const

export function MobileBotChangedLines({
  rows
}: {
  rows: readonly { kind: 'old' | 'new'; text: string }[]
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.block}>
      {rows.map(({ kind, text }, at) => (
        <View key={at} style={[styles.row, styles[`${kind}Row`]]}>
          <Text style={[styles.text, styles[kind]]}>{SIGN[kind]}</Text>
          <Text style={[styles.text, styles.words, styles[kind]]}>{text}</Text>
        </View>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  block: { borderRadius: concentricRadius(radii.surface, spacing.sm), overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    gap: spacing.xsm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs
  },
  text: { fontFamily: typography.monoFamily, fontSize: typography.metaSize, lineHeight: 20 },
  words: { flex: 1, minWidth: 0 },
  old: { color: colors.chatDiffRemoved },
  new: { color: colors.chatDiffAdded },
  oldRow: { backgroundColor: colors.textDiffRemovedBg },
  newRow: { backgroundColor: colors.textDiffAddedBg }
}))
