import type { ReactNode } from 'react'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import type { HomeTabId } from '../home/tabs/home-tabs'
import type { MobileHomeData } from '../home/use-mobile-home-data'
import { AnnouncementSheet } from './AnnouncementSheet'
import { noteHomeTouched, useLaunchAnnouncement } from './use-launch-announcement'

const style = { flex: 1 }

/** Home's gesture root, which slides up what is new when a launch opens on it. */
export function AnnouncingHome(props: {
  data: Pick<MobileHomeData, 'allClients' | 'hostStates'>
  focused: boolean
  onOpenTab: (tab: HomeTabId) => void
  children: ReactNode
}) {
  const { data, focused, onOpenTab } = props
  const news = useLaunchAnnouncement({
    focused,
    computers: data.allClients,
    states: data.hostStates
  })
  return (
    <GestureHandlerRootView style={style} onTouchStart={noteHomeTouched}>
      {props.children}
      <AnnouncementSheet entry={news.entry} onClose={news.onClose} onOpenTab={onOpenTab} />
    </GestureHandlerRootView>
  )
}
