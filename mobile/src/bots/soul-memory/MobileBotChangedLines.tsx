// Lines of a bot's soul or memory that went and came, as the desktop draws them: its History and a request.
import { Text, View } from 'react-native'
import type { BotChangedRow } from '#shared/bots/wishes/bot-wish-text-change'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { concentricRadius, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

const SIGN = { same: ' ', old: '−', new: '+' } as const

export function MobileBotChangedLines({
  rows,
  cut
}: {
  rows: readonly BotChangedRow[]
  /** Whether to stop a row after six lines. */
  cut?: (row: BotChangedRow) => boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  // Without its colors: what a line was, or what it becomes.
  const readAloud = ({ kind, parts }: BotChangedRow): string => {
    const text = parts.map((part) => part.text).join('')
    const said = { text: text || t('bots.wish.emptyLine', 'an empty line') }
    return kind === 'same'
      ? text
      : kind === 'old'
        ? t('bots.wish.before', 'Before: {{text}}', said)
        : t('bots.wish.after', 'After: {{text}}', said)
  }
  return (
    <View style={styles.block}>
      {rows.map((row, at) => (
        <View
          key={at}
          accessible
          accessibilityLabel={readAloud(row)}
          style={[styles.row, styles[`${row.kind}Row`]]}
        >
          <Text style={[styles.text, styles[row.kind]]}>{SIGN[row.kind]}</Text>
          <Text
            style={[styles.text, styles.words, styles[row.kind]]}
            {...(cut?.(row) ? { numberOfLines: 6 } : {})}
          >
            {row.parts.map(({ text, strong }, part) => (
              <Text key={part} style={strong ? styles[`${row.kind}Word`] : undefined}>
                {text || (row.kind === 'same' ? '' : '↵')}
              </Text>
            ))}
          </Text>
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
  same: { color: colors.textPrimary },
  old: { color: colors.chatDiffRemoved },
  new: { color: colors.chatDiffAdded },
  sameRow: {},
  oldRow: { backgroundColor: colors.textDiffRemovedBg },
  newRow: { backgroundColor: colors.textDiffAddedBg },
  sameWord: {},
  oldWord: { backgroundColor: colors.textDiffRemovedWord },
  newWord: { backgroundColor: colors.textDiffAddedWord }
}))
