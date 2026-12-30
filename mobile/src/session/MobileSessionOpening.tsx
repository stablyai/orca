import { useContext } from 'react'
import { StyleSheet, View } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { ChevronLeft, PanelLeftOpen } from 'lucide-react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHostSidebarReveal } from '../layout/host-sidebar-reveal'
import { useTopChromeSpace } from '../layout/use-top-chrome-space'
import { useRouteHandoff } from '../navigation/route-handoff'
import { firstParam } from '../navigation/route-param-reader'
import { RouteBesideHostListContext } from '../navigation/route-shown'
import { useThemedStyles } from '../theme/themed-styles'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { MobileSessionTitleBlock, sessionTitleTabMark } from './MobileSessionTitleBlock'
import { stylesSheet } from './mobile-session-styles'
import { MobileNativeChatComposerPlaceholder } from './native-chat/composer/MobileNativeChatComposerPlaceholder'
import {
  peekStoredChatTranscript,
  storedTabChatTranscriptIdentity
} from './native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import { buildMobileSessionTabSummary, isForkedChatTab } from './tabs/mobile-session-tab-rows'
import { opensBotItems } from './tabs/notification-pane-tab'
import { useLeaveSession } from './use-leave-session'
import {
  SessionOpeningPaneContext,
  useSessionOpensOnChat,
  useStoredOpeningTab
} from './use-session-opens-on-chat'

/** The session before it can draw itself: its name and Back, as its own bar has them, over an empty body. */
export function MobileSessionOpening({
  title
}: {
  /** What opens over the session, such as an item; without it, the session's own tab. */
  title?: string
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const revealSidebar = useHostSidebarReveal()
  const besideHostList = useContext(RouteBesideHostListContext)
  const topChrome = useTopChromeSpace()
  const params = useLocalSearchParams<Record<string, string | string[]>>()
  const hostId = firstParam(params.hostId)
  const leaveSession = useLeaveSession({ hostId, router })
  const name = firstParam(params.name)
  const chat = useStoredOpeningChat(hostId, firstParam(params.worktreeId))
  return (
    <View style={styles.container}>
      <View ref={topChrome.ref} onLayout={topChrome.onLayout}>
        <SafeAreaView
          style={
            topChrome.space && {
              paddingLeft: topChrome.space.left,
              paddingRight: topChrome.space.right,
              minHeight: topChrome.space.minHeight
            }
          }
          edges={topChrome.space ? [] : ['top']}
        >
          <NavBar
            leading={
              <>
                {revealSidebar ? (
                  <NavBarButton
                    accessibilityLabel={t('session.header.showSidebar', 'Show sidebar')}
                    icon={PanelLeftOpen}
                    onPress={revealSidebar}
                  />
                ) : null}
                {besideHostList ? null : (
                  <NavBarButton
                    accessibilityLabel={t('common.back', 'Back')}
                    icon={ChevronLeft}
                    onPress={leaveSession}
                  />
                )}
              </>
            }
            center={
              <MobileSessionTitleBlock
                title={chat?.title ?? name}
                forked={chat !== null && isForkedChatTab(chat.tab)}
                leading={chat ? sessionTitleTabMark(chat) : undefined}
                subtitle={chat ? name : ''}
                status={null}
                accessibilityLabel={chat?.title ?? name}
                showConnectionRetry={false}
                onRetry={() => {}}
              />
            }
            style={barStyles.inChrome}
          />
        </SafeAreaView>
      </View>
      {title ? (
        <MobileStateView loading title={title} />
      ) : (
        <MobileSessionOpeningBody
          title={t('session.routeScreen.openingWorkspace', 'Opening workspace')}
        />
      )}
    </View>
  )
}

/** The chat drawn next, whose title the bar can have already. A bot's Home has another. */
function useStoredOpeningChat(hostId: string, worktreeId: string) {
  const t = useMobileTranslation()
  const tab = useStoredOpeningTab()
  const pane = useContext(SessionOpeningPaneContext)
  const { state } = useHostClient(hostId, { passive: true })
  if (tab?.type !== 'agent-session' || worktreeId.startsWith('folder:')) {
    return null
  }
  const identity = storedTabChatTranscriptIdentity(hostId, worktreeId, tab)
  // As useMobileSessionStoredChatTab: while connected, a named chat needs no copy on the phone.
  const opens = pane && !opensBotItems(pane) && state === 'connected'
  return identity && (opens || peekStoredChatTranscript(identity))
    ? buildMobileSessionTabSummary(tab, new Map(), 0, t)
    : null
}

/** The empty body while tabs are on their way: a chat's canvas and composer where a chat will open. */
export function MobileSessionOpeningBody({
  title,
  onRetry,
  connecting = false
}: {
  title: string
  onRetry?: () => void
  /** The computer is still being reached, which the title says for a chat too. */
  connecting?: boolean
}) {
  const t = useMobileTranslation()
  const opensOnChat = useSessionOpensOnChat()
  return (
    <>
      <MobileStateView
        loading
        onRetry={onRetry}
        title={
          opensOnChat && !connecting
            ? t('session.nativeChatView.loading', 'Loading conversation…')
            : title
        }
      />
      {opensOnChat ? <MobileNativeChatComposerPlaceholder /> : null}
    </>
  )
}

const barStyles = StyleSheet.create({
  inChrome: { backgroundColor: 'transparent', borderBottomWidth: 0 }
})
