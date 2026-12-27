// The item page's body while the item loads or when it couldn't be opened; it fills the page so the step
// row, when there is one, stays at the bottom.
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileBotTextButton } from '../core/MobileBotTextButton'

export function MobileBotItemPageMissing({
  failed,
  notFound,
  hostName,
  onRetry
}: {
  failed: boolean
  notFound: boolean
  hostName: string
  onRetry: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.fill}>
      {failed ? (
        <View style={styles.missing}>
          <Text style={styles.missingTitle}>
            {t('bots.items.open.failed', 'Couldn’t open this item.')}
          </Text>
          <Text style={styles.missingBody}>
            {notFound
              ? t(
                  'bots.items.open.notFound',
                  '{{host}} didn’t find it. It may belong to a bot on another computer.',
                  { host: hostName }
                )
              : t('bots.items.open.noAnswer', '{{host}} didn’t answer.', { host: hostName })}
          </Text>
          <MobileBotTextButton label={t('bots.items.retry', 'Retry')} onPress={onRetry} />
        </View>
      ) : (
        <Text style={styles.missingBody}>{t('bots.items.loading', 'Loading items…')}</Text>
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  fill: { flex: 1 },
  missing: { alignItems: 'center', paddingVertical: spacing.xl, gap: spacing.sm },
  missingTitle: { ...type.emptyTitle, color: colors.textPrimary, textAlign: 'center' },
  missingBody: {
    ...type.emptyBody,
    color: colors.textSecondary,
    textAlign: 'center',
    paddingHorizontal: spacing.lg
  }
}))
