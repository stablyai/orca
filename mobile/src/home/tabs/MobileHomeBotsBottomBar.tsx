import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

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
