import { rowNeedsYou } from '../../agents/agent-list-rows'
import { CountBadge } from '../../components/feedback/CountBadge'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { NavRailButton } from '../../components/nav-bar/NavRailButton'
import { HOME_TAB_ICONS } from '../../home/tabs/home-tab-icons'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useNavRailRoomOverKeyboard } from '../../layout/nav-rail'
import { useOpenHomeTab } from '../../navigation/home-tab-request'
import type { MobileSessionGroups } from '../mobile-session-groups'
import { useSessionThreads } from './use-session-threads'

const HomeThreadsIcon = HOME_TAB_ICONS.agents
const ThreadsIcon = ({ color = '' }: { color?: string }) => (
  <HomeThreadsIcon size={26} color={color} active />
)

/** The side strip's lowest button in a session: the other threads, counting those that need you. */
export function SessionThreadsButton({
  hostId,
  openPaneKey,
  onLeave
}: {
  hostId: string
  /** The thread on screen, which asks for itself. */
  openPaneKey: string | undefined
  /** Asks about unsaved notes first. */
  onLeave: MobileSessionGroups['markdownActions']['requestLeaveSession']
}) {
  const t = useMobileTranslation()
  const threads = useSessionThreads(hostId)
  const openHomeTab = useOpenHomeTab()
  // Over the keyboard the message being typed has the strip.
  const covered = useNavRailRoomOverKeyboard() !== null
  if (covered) {
    return null
  }
  const needYou = threads.filter(
    (row) => rowNeedsYou(row) && row.entry.agent.paneKey !== openPaneKey
  ).length
  const label = t('home.tabs.sessions', 'Threads')
  const needYouLabel =
    needYou === 1
      ? t('session.tabBar.needYou_one', '{{count}} needs you', { count: needYou })
      : t('session.tabBar.needYou_other', '{{count}} need you', { count: needYou })
  return (
    <NavRailButton slot="main">
      <NavBarButton
        icon={ThreadsIcon}
        badge={<CountBadge count={needYou} />}
        accessibilityLabel={needYou > 0 ? `${label}, ${needYouLabel}` : label}
        onPress={() => onLeave(undefined, () => openHomeTab('agents'))}
      />
    </NavRailButton>
  )
}
