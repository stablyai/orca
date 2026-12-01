import { ArrowUpDown } from 'lucide-react-native'
import { useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Text, View, type HostInstance } from 'react-native'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { MobileSearchField } from '../../components/controls/MobileSearchField'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsScreen } from '../../settings/settings-screen-frame'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import type { HomeUsageCard } from '../tabs/home-usage-cards'
import {
  filterUsageCards,
  sortUsageCards,
  splitUsageCards,
  type UsageAccountSort
} from '../tabs/home-usage-rows'
import { formatUsageUpdated, UsageAccountGroup } from '../tabs/UsageAccountGroup'
import { usageCardLabel } from '../tabs/UsageAccountRow'

/**
 * Every login of one provider, behind the Usage tab's "Show all": search and sort run over the accounts the
 * phone already has, accounts with usage first and those without any under "No usage".
 */
export function UsageAccountsPage(props: {
  title: string
  /** null while the first snapshot is out. */
  cards: readonly HomeUsageCard[] | null
  updatedAt: number | null
  now: number
  reducedMotion: boolean
  /** Replaces the list, e.g. while the computer is offline. */
  emptyMessage?: string
  onBack: () => void
  onOpenAccounts: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<UsageAccountSort>('5h')
  const [menuOpen, setMenuOpen] = useState(false)
  const sortButton = useRef<HostInstance>(null)

  // Typing re-filters only; the sort reruns when the accounts or the column change.
  const sorted = useMemo(
    () => (props.cards ? sortUsageCards(props.cards, sort, (card) => usageCardLabel(card, t)) : []),
    [props.cards, sort, t]
  )
  const { inUse, noUsage } = useMemo(
    () => splitUsageCards(filterUsageCards(sorted, query, (card) => usageCardLabel(card, t))),
    [sorted, query, t]
  )

  const sortLabels: Record<UsageAccountSort, string> = {
    '5h': t('accounts.screen.sessionWindow', '5h'),
    '7d': t('accounts.screen.weeklyWindow', '7d'),
    name: t('home.usage.sortName', 'Name')
  }
  const sortMenu: ActionSheetAction[] = (['5h', '7d', 'name'] as const).map((key) => ({
    id: key,
    label: sortLabels[key],
    checked: sort === key,
    onPress: () => setSort(key)
  }))
  // The first group carries the "Updated" note, whichever one that is.
  const updated = formatUsageUpdated(props.updatedAt, props.now, t)
  const rowHint = t('home.usage.openComputerAccountsHint', 'Opens this computer’s accounts')

  const body = (() => {
    if (props.emptyMessage) {
      return <Text style={styles.message}>{props.emptyMessage}</Text>
    }
    if (!props.cards) {
      return (
        <View style={styles.loading}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
        </View>
      )
    }
    if (inUse.length === 0 && noUsage.length === 0) {
      return (
        <Text style={styles.message}>
          {t('home.usage.noMatches', 'No accounts match “{{query}}”', { query: query.trim() })}
        </Text>
      )
    }
    return (
      <>
        {inUse.length > 0 ? (
          <>
            <MobileHomeSectionHeading
              title={t('home.usage.inUse', 'In use')}
              count={inUse.length}
              first={false}
              aside={updated}
            />
            <UsageAccountGroup
              cards={inUse}
              now={props.now}
              reducedMotion={props.reducedMotion}
              onPressRow={props.onOpenAccounts}
              rowAccessibilityHint={rowHint}
            />
          </>
        ) : null}
        {noUsage.length > 0 ? (
          <>
            <MobileHomeSectionHeading
              title={t('home.usage.noUsage', 'No usage')}
              count={noUsage.length}
              first={false}
              aside={inUse.length === 0 ? updated : undefined}
            />
            <UsageAccountGroup
              cards={noUsage}
              now={props.now}
              reducedMotion={props.reducedMotion}
              onPressRow={props.onOpenAccounts}
              rowAccessibilityHint={rowHint}
            />
          </>
        ) : null}
      </>
    )
  })()

  return (
    <SettingsScreen
      title={props.title}
      onBack={props.onBack}
      holdsTextField
      trailing={
        props.cards && !props.emptyMessage ? (
          <NavBarButton
            ref={sortButton}
            icon={ArrowUpDown}
            accessibilityLabel={t('home.usage.sortBy', 'Sort by {{column}}', {
              column: sortLabels[sort]
            })}
            active={menuOpen}
            onPress={() => setMenuOpen(true)}
          />
        ) : undefined
      }
      overlays={
        <PullDownMenu
          visible={menuOpen}
          anchorRef={sortButton}
          groups={[sortMenu]}
          onClose={() => setMenuOpen(false)}
        />
      }
    >
      {props.cards && !props.emptyMessage ? (
        <MobileSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('home.usage.searchAccounts', 'Search accounts')}
          style={styles.search}
        />
      ) : null}
      {body}
    </SettingsScreen>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  search: { marginBottom: spacing.xs },
  loading: { alignItems: 'center', paddingVertical: 60 },
  message: {
    fontSize: 15,
    lineHeight: 20,
    color: colors.textSecondary,
    textAlign: 'center',
    paddingHorizontal: spacing.xl,
    paddingVertical: 40
  }
}))
