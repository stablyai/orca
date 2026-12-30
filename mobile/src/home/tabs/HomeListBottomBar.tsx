import { SquarePen } from 'lucide-react-native'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

/** The one bar above the tabs on Bots, Threads and Workspaces: search and a new chat.
 *  Only what is searched differs. */
export function HomeListBottomBar(props: {
  query: string
  onQueryChange: (query: string) => void
  placeholder: string
  onCoveredHeightChange: (height: number) => void
  /** Opens the chat composer. Absent while no computer is connected to start one on, which dims its
   *  button rather than widening the field around it. */
  onNewChat?: () => void
}) {
  const t = useMobileTranslation()
  const { onNewChat } = props
  return (
    <BottomSearchBar
      value={props.query}
      onChangeText={props.onQueryChange}
      placeholder={props.placeholder}
      // The tab bar under it already keeps clear of the home indicator.
      bottomInset={0}
      grouped
      primary={{
        icon: SquarePen,
        accessibilityLabel: t('bots.shared.newChat', 'New chat'),
        disabled: onNewChat === undefined,
        onPress: () => onNewChat?.()
      }}
      onCoveredHeightChange={props.onCoveredHeightChange}
    />
  )
}
