import { ListFilter } from 'lucide-react-native'
import { useState } from 'react'
import { botSearchTextMatcher } from '../../../../src/shared/bots/sidebar/bot-sidebar-search'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup } from '../../components/list/ListGroup'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SwitchRow } from '../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { HomeBotFolder } from '../bots/home-bot-folders'
import type { HomeBotRow } from '../bots/home-bot-rows'

/** The rows a search leaves: its name, its computer's or its folder's matches as on desktop. */
export function filterHomeBotRows(
  rows: readonly HomeBotRow[],
  query: string,
  folders: readonly HomeBotFolder[]
): readonly HomeBotRow[] {
  if (query.trim() === '') {
    return rows
  }
  const found = botSearchTextMatcher(query, new Map())
  const inFoundFolder = new Set(
    folders.flatMap((folder) => (found(folder.name) ? folder.keys : []))
  )
  return rows.filter(
    (row) => found(row.title) || found(row.hostLabel) || inFoundFolder.has(row.key)
  )
}

export function MobileHomeBotsBottomBar(props: {
  query: string
  onQueryChange: (query: string) => void
  onCoveredHeightChange: (height: number) => void
  placeholder?: string
  pausedFilter?: { showPaused: boolean; onChange: (show: boolean) => void }
}) {
  const t = useMobileTranslation()
  const { pausedFilter } = props
  const [showFilters, setShowFilters] = useState(false)
  const close = () => setShowFilters(false)
  const title = t('agents.filterSheet.title', 'Filter')
  const leading = pausedFilter
    ? {
        icon: ListFilter,
        accessibilityLabel: pausedFilter.showPaused
          ? title
          : t('agents.filterSheet.activeLabel', 'Filter, {{count}} active', { count: 1 }),
        badge: pausedFilter.showPaused ? 0 : 1,
        onPress: () => setShowFilters(true)
      }
    : undefined
  return (
    <>
      <BottomSearchBar
        value={props.query}
        onChangeText={props.onQueryChange}
        placeholder={props.placeholder ?? t('home.bots.search', 'Search bots')}
        // The tab bar under it already keeps clear of the home indicator.
        bottomInset={0}
        grouped
        leading={leading}
        onCoveredHeightChange={props.onCoveredHeightChange}
      />
      {pausedFilter ? (
        <BottomDrawer visible={showFilters} onClose={close}>
          <SheetHeader
            title={title}
            trailing={{ label: t('agents.filterSheet.done', 'Done'), onPress: close }}
          />
          <ListGroup>
            <SwitchRow
              label={t('home.bots.showPaused', 'Show paused bots')}
              value={pausedFilter.showPaused}
              onChange={pausedFilter.onChange}
            />
          </ListGroup>
        </BottomDrawer>
      ) : null}
    </>
  )
}
