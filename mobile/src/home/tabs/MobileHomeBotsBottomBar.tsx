import { SlidersHorizontal } from 'lucide-react-native'
import { useState } from 'react'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup } from '../../components/list/ListGroup'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SwitchRow } from '../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { HomeBotFolder } from '../bots/home-bot-folders'
import type { HomeBotRow } from '../bots/home-bot-rows'

/** The rows a search leaves: its name, its computer's or its folder's has the words typed. */
export function filterHomeBotRows(
  rows: readonly HomeBotRow[],
  query: string,
  folders: readonly HomeBotFolder[]
): readonly HomeBotRow[] {
  const words = query.trim().toLowerCase()
  if (words === '') {
    return rows
  }
  const inFoundFolder = new Set(
    folders.flatMap((folder) => (folder.name.toLowerCase().includes(words) ? folder.keys : []))
  )
  return rows.filter(
    (row) =>
      row.title.toLowerCase().includes(words) ||
      row.hostLabel.toLowerCase().includes(words) ||
      inFoundFolder.has(row.key)
  )
}

export function MobileHomeBotsBottomBar(props: {
  query: string
  onQueryChange: (query: string) => void
  showPaused: boolean
  onShowPausedChange: (show: boolean) => void
  onCoveredHeightChange: (height: number) => void
}) {
  const t = useMobileTranslation()
  const [showFilters, setShowFilters] = useState(false)
  const close = () => setShowFilters(false)
  const title = t('agents.filterSheet.title', 'Filter')
  return (
    <>
      <BottomSearchBar
        value={props.query}
        onChangeText={props.onQueryChange}
        placeholder={t('home.bots.search', 'Search bots')}
        // The tab bar under it already keeps clear of the home indicator.
        bottomInset={0}
        grouped
        leading={{
          icon: SlidersHorizontal,
          accessibilityLabel: props.showPaused
            ? title
            : t('agents.filterSheet.activeLabel', 'Filter, {{count}} active', { count: 1 }),
          badge: props.showPaused ? 0 : 1,
          onPress: () => setShowFilters(true)
        }}
        onCoveredHeightChange={props.onCoveredHeightChange}
      />
      <BottomDrawer visible={showFilters} onClose={close}>
        <SheetHeader
          title={title}
          trailing={{ label: t('agents.filterSheet.done', 'Done'), onPress: close }}
        />
        <ListGroup>
          <SwitchRow
            label={t('home.bots.showPaused', 'Show paused bots')}
            value={props.showPaused}
            onChange={props.onShowPausedChange}
          />
        </ListGroup>
      </BottomDrawer>
    </>
  )
}
