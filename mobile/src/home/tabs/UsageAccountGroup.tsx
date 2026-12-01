import { ChevronRight } from 'lucide-react-native'
import { Fragment } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { homeListStylesSheet } from '../home-list-styles'
import type { HomeUsageCard } from './home-usage-cards'
import { mobileHomeUsageStylesSheet } from './mobile-home-usage-styles'
import { UsageAccountRow } from './UsageAccountRow'

/** A provider's "Updated 1m ago" note; undefined before its first read. */
export function formatUsageUpdated(
  updatedAt: number | null,
  now: number,
  t: Translate
): string | undefined {
  if (updatedAt == null) {
    return undefined
  }
  return now - updatedAt < 60_000
    ? t('home.usage.updatedJustNow', 'Updated just now')
    : t('home.usage.updatedAgo', 'Updated {{time}} ago', {
        time: formatTimeAgo(updatedAt, now, t)
      })
}

/** One inset group of account rows, separators starting at the text, with an optional "Show all" last. */
export function UsageAccountGroup(props: {
  cards: readonly HomeUsageCard[]
  now: number
  reducedMotion: boolean
  onPressRow?: () => void
  rowAccessibilityHint?: string
  onShowAll?: () => void
}) {
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <View style={homeListStyles.group}>
      {props.cards.map((card, index) => (
        <Fragment key={card.accountId ?? 'default'}>
          {index > 0 ? <View style={homeListStyles.separator} /> : null}
          <UsageAccountRow
            card={card}
            now={props.now}
            reducedMotion={props.reducedMotion}
            onPress={props.onPressRow}
            accessibilityHint={props.rowAccessibilityHint}
          />
        </Fragment>
      ))}
      {props.onShowAll ? (
        <>
          <View style={homeListStyles.separator} />
          <Pressable
            accessibilityRole="button"
            style={({ pressed }) => [
              homeListStyles.actionRow,
              homeListStyles.columnActionRow,
              pressed && homeListStyles.rowPressed
            ]}
            onPress={props.onShowAll}
          >
            <View style={homeListStyles.actionColumn} />
            <Text style={styles.showAllLabel} numberOfLines={1}>
              {t('home.usage.showAll', 'Show all')}
            </Text>
            <View style={styles.showAllChevron}>
              <ChevronRight size={16} color={colors.textMuted} />
            </View>
          </Pressable>
        </>
      ) : null}
    </View>
  )
}
