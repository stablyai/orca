import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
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

/** The Bots tab's search, above the tabs. Asking and asleep bots show on their faces, so there's no
 *  filter to set. */
export function MobileHomeBotsBottomBar(props: {
  query: string
  onQueryChange: (query: string) => void
  onCoveredHeightChange: (height: number) => void
}) {
  const t = useMobileTranslation()
  return (
    <BottomSearchBar
      value={props.query}
      onChangeText={props.onQueryChange}
      placeholder={t('home.bots.search', 'Search bots')}
      // The tab bar under it already keeps clear of the home indicator.
      bottomInset={0}
      grouped
      onCoveredHeightChange={props.onCoveredHeightChange}
    />
  )
}
