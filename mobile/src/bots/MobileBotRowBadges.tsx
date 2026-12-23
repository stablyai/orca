import { Text, View } from 'react-native'
import { Lightbulb } from 'lucide-react-native'
import { CountBadge } from '../components/feedback/CountBadge'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** What needs you, as one badge wherever it's counted: rows, the folded Bots header, the Items tab. */
export function MobileBotNeedsYouCount({ count }: { count: number }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View
      style={styles.needsYou}
      accessible
      accessibilityRole="image"
      accessibilityLabel={t('bots.items.needYouCount', '{{count}} items need you', {
        count,
        defaultValue_one: '{{count}} item needs you'
      })}
    >
      <CountBadge count={count} />
    </View>
  )
}

/** A bot's new Up next suggestions, in the fold's muted count style, as the desktop's lightbulb. */
export function MobileBotUpNextCount({ count }: { count: number }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View
      style={styles.upNext}
      accessible
      accessibilityRole="image"
      accessibilityLabel={t('bots.upNext.newInUpNext', '{{count}} new in Suggestions', { count })}
    >
      <Lightbulb size={12} color={colors.textMuted} />
      <Text style={styles.count}>{count}</Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  count: { ...type.meta, color: colors.textMuted },
  upNext: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs },
  needsYou: { flexDirection: 'row' }
}))
