import { SlidersHorizontal } from 'lucide-react-native'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup, SectionHeader } from '../../components/list/ListGroup'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SwitchRow } from '../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import type { HomeBotFolder } from '../bots/home-bot-folders'
import type { HomeBotRow } from '../bots/home-bot-rows'

export type HomeBotsFilter = { needsYouOnly: boolean; showPaused: boolean }

export const DEFAULT_HOME_BOTS_FILTER: HomeBotsFilter = { needsYouOnly: false, showPaused: true }

/** How many choices differ from the defaults; the filter button shows it. */
export function homeBotsFilterCount(filter: HomeBotsFilter): number {
  return [
    filter.needsYouOnly !== DEFAULT_HOME_BOTS_FILTER.needsYouOnly,
    filter.showPaused !== DEFAULT_HOME_BOTS_FILTER.showPaused
  ].filter(Boolean).length
}

/** The rows the search and filter leave: its name, its computer's or its folder's has the words typed. */
export function filterHomeBotRows(
  rows: readonly HomeBotRow[],
  query: string,
  filter: HomeBotsFilter,
  folders: readonly HomeBotFolder[]
): readonly HomeBotRow[] {
  const words = query.trim().toLowerCase()
  if (words === '' && homeBotsFilterCount(filter) === 0) {
    return rows
  }
  const inFoundFolder =
    words !== '' &&
    new Set(
      folders.flatMap((folder) => (folder.name.toLowerCase().includes(words) ? folder.keys : []))
    )
  return rows.filter(
    (row) =>
      (!filter.needsYouOnly || row.needsYou > 0) &&
      (filter.showPaused || row.kind !== 'bot' || !row.bot.paused) &&
      (!inFoundFolder ||
        row.title.toLowerCase().includes(words) ||
        row.hostLabel.toLowerCase().includes(words) ||
        inFoundFolder.has(row.key))
  )
}

/** The Bots tab's bar above the tabs, as the Agents tab's: filter and search. */
export function MobileHomeBotsBottomBar(props: {
  query: string
  onQueryChange: (query: string) => void
  filter: HomeBotsFilter
  onFilterChange: (filter: HomeBotsFilter) => void
  onCoveredHeightChange: (height: number) => void
}) {
  const t = useMobileTranslation()
  const [showFilters, setShowFilters] = useState(false)
  const count = homeBotsFilterCount(props.filter)
  return (
    <>
      <BottomSearchBar
        value={props.query}
        onChangeText={props.onQueryChange}
        placeholder={t('home.bots.search', 'Search bots')}
        // The tab bar under it already keeps clear of the home indicator.
        bottomInset={0}
        leading={{
          icon: SlidersHorizontal,
          accessibilityLabel:
            count === 0
              ? t('agents.filterSheet.title', 'Filter')
              : t('agents.filterSheet.activeLabel', 'Filter, {{count}} active', { count }),
          onPress: () => setShowFilters(true),
          badge: count
        }}
        onCoveredHeightChange={props.onCoveredHeightChange}
      />
      <BottomDrawer visible={showFilters} onClose={() => setShowFilters(false)}>
        <View style={styles.header}>
          <SheetHeader
            title={t('agents.filterSheet.title', 'Filter')}
            leading={{
              label: t('agents.filterSheet.reset', 'Reset'),
              onPress: () => props.onFilterChange(DEFAULT_HOME_BOTS_FILTER),
              disabled: count === 0
            }}
            trailing={{
              label: t('agents.filterSheet.done', 'Done'),
              onPress: () => setShowFilters(false)
            }}
          />
        </View>
        {/* Positive switches, on by default where nothing is hidden, as Workspace options. */}
        <SectionHeader title={t('agents.filterSheet.show', 'Show')} first />
        <ListGroup>
          <SwitchRow
            label={t('home.bots.filterNeedsYou', 'Needs you only')}
            value={props.filter.needsYouOnly}
            onChange={(needsYouOnly) => props.onFilterChange({ ...props.filter, needsYouOnly })}
          />
          <SwitchRow
            label={t('home.bots.filterPaused', 'Paused')}
            accessibilityLabel={t('home.bots.filterPausedLabel', 'Show paused bots')}
            value={props.filter.showPaused}
            onChange={(showPaused) => props.onFilterChange({ ...props.filter, showPaused })}
          />
        </ListGroup>
      </BottomDrawer>
    </>
  )
}

const styles = StyleSheet.create({ header: { marginBottom: spacing.xs } })
