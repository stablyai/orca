import { useState } from 'react'
import { SlidersHorizontal } from 'lucide-react-native'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { HomeBotFolder } from '../bots/home-bot-folders'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { HOME_BOTS_SORT_MODES, type HomeBotsSortMode } from '../bots/home-bot-desktop-order'
import { DEFAULT_HOME_BOTS_SORT_MODE } from '../bots/home-bots-sort-mode'
import type { Translate } from '../../i18n/mobile-i18n'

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

function sortModeLabel(mode: HomeBotsSortMode, t: Translate): string {
  switch (mode) {
    case 'recent':
      return t('hostScreen.workspaceOptionControls.recent', 'Recent')
    case 'smart':
      return t('hostScreen.workspaceOptionControls.agentActivitySort', 'Agent Activity')
    case 'name':
      return t('hostScreen.workspaceOptionControls.name', 'Name')
    case 'manual':
      return t('hostScreen.workspaceOptionControls.manual', 'Manual')
    case 'computer':
      return t('home.bots.sort.computer', 'Same as computer')
  }
}

/** The Bots tab's search, with Sort beside it. Asking and asleep bots show on their faces, so there's no
 *  filter to set. */
export function MobileHomeBotsBottomBar(props: {
  query: string
  onQueryChange: (query: string) => void
  sort: { mode: HomeBotsSortMode; onChange: (mode: HomeBotsSortMode) => void }
  onCoveredHeightChange: (height: number) => void
}) {
  const t = useMobileTranslation()
  const [showSort, setShowSort] = useState(false)
  const sorted = props.sort.mode !== DEFAULT_HOME_BOTS_SORT_MODE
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
          accessibilityLabel: sorted
            ? t('home.bots.sort.activeLabel', 'Sort bots, {{mode}}', {
                mode: sortModeLabel(props.sort.mode, t)
              })
            : t('home.bots.sort.label', 'Sort bots'),
          onPress: () => setShowSort(true),
          badge: sorted ? 1 : 0
        }}
        onCoveredHeightChange={props.onCoveredHeightChange}
      />
      <BottomDrawer visible={showSort} onClose={() => setShowSort(false)}>
        <SheetHeader
          title={t('home.bots.sort.label', 'Sort bots')}
          trailing={{
            label: t('agents.filterSheet.done', 'Done'),
            onPress: () => setShowSort(false)
          }}
        />
        <SectionHeader title={t('agentHistory.filterSheet.sortBy', 'Sort by')} first />
        <ListGroup>
          {HOME_BOTS_SORT_MODES.map((mode) => (
            <ListRow
              key={mode}
              title={sortModeLabel(mode, t)}
              selected={mode === props.sort.mode}
              onPress={() => props.sort.onChange(mode)}
            />
          ))}
        </ListGroup>
      </BottomDrawer>
    </>
  )
}
