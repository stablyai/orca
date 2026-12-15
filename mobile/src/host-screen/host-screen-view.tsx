import { memo, useEffect, useState, type ComponentProps } from 'react'
import { AccessibilityInfo, Pressable, Text, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { TransientToast } from '../components/feedback/TransientToast'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SafeAreaView } from 'react-native-safe-area-context'
import { hostScreenStylesSheet as stylesSheet } from './host-screen-styles'
import { HostBottomBar } from './host-bottom-bar'
import { HostScreenHeader } from './host-screen-header'
import { HostScreenOverlays } from './host-screen-overlays'
import { HostWorkspaceList } from './workspace-list/host-workspace-list'
import type { HostScreenController } from './use-host-screen-controller'
import { useMobileBotGroupEditor } from '../bots/use-mobile-bot-group-editor'
import { useThemedStyles } from '../theme/themed-styles'
import { HostConversations } from './HostConversations'
import { conversationCopy } from './conversation-copy'
import { conversationStylesSheet } from './conversation-styles'

// As long as the app's other transient toasts stay up.
const NOTICE_TOAST_MS = 3_000

// Kept outside the frozen list so hiding the sidebar cancels pending notice timers immediately.
function HostNoticeToast({
  controller,
  bottomBarHeight
}: {
  controller: HostScreenController
  bottomBarHeight: number
}) {
  const { hidden, noticeParam, routeNotice, setDismissedNotice, state } = controller
  const { actionError, serverNotice, setActionError, setServerNotice } = state
  const sheetOpen =
    state.showWorkspaceOptions || state.actionTarget !== null || state.showNewWorktree
  const notice = hidden || sheetOpen ? null : actionError || serverNotice || routeNotice || null
  // Keyed to the notice alone, so other updates to the page don't restart its three seconds.
  useEffect(() => {
    if (!notice) {
      return
    }
    AccessibilityInfo.announceForAccessibility(notice)
    const timer = setTimeout(() => {
      if (actionError) {
        setActionError('')
      } else if (serverNotice) {
        setServerNotice(null)
      } else {
        setDismissedNotice(noticeParam ?? null)
      }
    }, NOTICE_TOAST_MS)
    return () => clearTimeout(timer)
  }, [
    notice,
    actionError,
    serverNotice,
    setActionError,
    setServerNotice,
    noticeParam,
    setDismissedNotice
  ])
  return <TransientToast message={notice} bottomInset={bottomBarHeight} />
}

// Skip workspace-list reconciliation while an embedded sidebar stays mounted off-screen.
const HostWorkspaceListWhenVisible = memo(
  ({
    hidden: _hidden,
    ...props
  }: ComponentProps<typeof HostWorkspaceList> & { hidden: boolean }) => (
    <HostWorkspaceList {...props} />
  ),
  (_prev, next) => next.hidden
)

export function HostScreenView({ controller }: { controller: HostScreenController }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [advanced, setAdvanced] = useState(false)
  const conversationStyles = useThemedStyles(conversationStylesSheet)
  const [bottomBarHeight, setBottomBarHeight] = useState(0)
  const botGroupEditor = useMobileBotGroupEditor(controller)
  if (controller.state.error) {
    return (
      <View style={styles.container}>
        <MobileStateView
          icon={CircleAlert}
          title={controller.state.error}
          action={{ label: t('common.back', 'Back'), onPress: controller.actions.leaveHost }}
        />
      </View>
    )
  }

  const pairingRefused = controller.connectionVerdict.kind === 'auth-failed'
  if (!advanced && !pairingRefused) {
    return (
      <View style={styles.container}>
        <HostConversations controller={controller} onWorkspaces={() => setAdvanced(true)} />
        <HostScreenOverlays controller={controller} />
      </View>
    )
  }

  return (
    <View style={styles.container}>
      <SafeAreaView style={styles.topChromeSafeArea} edges={['top']}>
        <HostScreenHeader controller={controller} />
        {pairingRefused ? null : (
          <Pressable
            onPress={() => setAdvanced(false)}
            style={conversationStyles.agentButton}
            accessibilityRole="button"
          >
            <Text style={conversationStyles.actionText}>{conversationCopy().back}</Text>
          </Pressable>
        )}
      </SafeAreaView>
      <HostWorkspaceListWhenVisible
        hidden={controller.hidden}
        controller={controller}
        botGroupEditor={botGroupEditor}
        bottomBarHeight={bottomBarHeight}
      />
      <HostNoticeToast controller={controller} bottomBarHeight={bottomBarHeight} />
      <HostBottomBar controller={controller} onCoveredHeightChange={setBottomBarHeight} />
      <HostScreenOverlays controller={controller} />
      {botGroupEditor.sheets}
    </View>
  )
}
