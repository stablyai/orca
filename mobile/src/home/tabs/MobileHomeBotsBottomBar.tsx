import { botSearchTextMatcher } from '../../../../src/shared/bots/sidebar/bot-sidebar-search'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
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

/** The Bots tab's search, above the tabs. Asking and asleep bots show on their faces, so there's no
 *  filter to set. */
export function MobileHomeBotsBottomBar(props: {
  query: string
  onQueryChange: (query: string) => void
  onCoveredHeightChange: (height: number) => void
  placeholder?: string
}) {
  const t = useMobileTranslation()
  return (
    <BottomSearchBar
      value={props.query}
      onChangeText={props.onQueryChange}
      placeholder={props.placeholder ?? t('home.bots.search', 'Search bots')}
      // The tab bar under it already keeps clear of the home indicator.
      bottomInset={0}
      grouped
      inColumn
      onCoveredHeightChange={props.onCoveredHeightChange}
    />
  )
}
