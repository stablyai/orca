import { ChevronLeft, CircleAlert } from 'lucide-react-native'
import { lazy, Suspense, memo, useCallback, useEffect, useState, type ComponentProps } from 'react'
import { AccessibilityInfo, StyleSheet, View } from 'react-native'
import { TransientToast } from '../components/feedback/TransientToast'
import { SafeAreaView } from 'react-native-safe-area-context'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { PageTitle, useCollapsingTitle } from '../components/nav-bar/PageTitle'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { useThemedStyles } from '../theme/themed-styles'
import { hostScreenStylesSheet as stylesSheet } from './host-screen-styles'
import { HostBottomBar } from './host-bottom-bar'
import { HostConnectionStatus, HostScreenHeader } from './host-screen-header'
import { HostScreenOverlays } from './host-screen-overlays'
import { HostWorkspaceList } from './workspace-list/host-workspace-list'
import type { HostScreenController } from './use-host-screen-controller'
import { useMobileBotGroupEditor } from '../bots/use-mobile-bot-group-editor'

const HostCommanderScreen = lazy(() => import('./host-commander-screen'))

function CommanderLoading({ title, onBack }: { title: string; onBack: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  useBackClaim(() => {
    onBack()
    return true
  })
  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      <NavBar
        title={title}
        leading={
          <NavBarButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={onBack}
          />
        }
      />
      <MobileStateView loading title={t('commander.memoryLoading', 'Loading…')} />
    </SafeAreaView>
  )
}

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
  const [commanderHost, setCommanderHost] = useState<string | null>(null)
  const [commanderOpen, setCommanderOpen] = useState(false)
  const closeCommander = useCallback(() => setCommanderOpen(false), [])
  const openCommander = () => {
    setCommanderHost(controller.hostId)
    setCommanderOpen(true)
  }
  const mountedCommander = commanderHost !== null && commanderHost === controller.hostId
  const showingCommander = mountedCommander && commanderOpen
  const [bottomBarHeight, setBottomBarHeight] = useState(0)
  const listRef = controller.activeWorktreeScroll.sectionListRef
  const scrollTo = useCallback(
    (offset: number) =>
      listRef.current?.getScrollResponder()?.scrollTo({ y: offset, animated: true }),
    [listRef]
  )
  const collapsingTitle = useCollapsingTitle(scrollTo)
  const botGroupEditor = useMobileBotGroupEditor(controller)
  return (
    <View style={styles.container}>
      {mountedCommander && (
        <View style={showingCommander ? styles.container : layout.hidden}>
          <Suspense
            fallback={
              showingCommander && (
                <CommanderLoading title={controller.hostDisplay.title} onBack={closeCommander} />
              )
            }
          >
            <HostCommanderScreen
              key={commanderHost}
              controller={controller}
              active={showingCommander}
              onClose={closeCommander}
            />
          </Suspense>
        </View>
      )}
      {!showingCommander &&
        (controller.state.error ? (
          <MobileStateView
            icon={CircleAlert}
            title={controller.state.error}
            action={{ label: t('common.back', 'Back'), onPress: controller.actions.leaveHost }}
          />
        ) : (
          <>
            <SafeAreaView style={styles.topChromeSafeArea} edges={['top']}>
              <HostScreenHeader
                controller={controller}
                collapsingTitle={collapsingTitle}
                onOpenCommander={openCommander}
              />
            </SafeAreaView>
            <HostWorkspaceListWhenVisible
              hidden={controller.hidden}
              botGroupEditor={botGroupEditor}
              controller={controller}
              bottomBarHeight={bottomBarHeight}
              pageTitle={{
                element: (
                  <PageTitle
                    title={controller.hostDisplay.title}
                    subtitle={<HostConnectionStatus controller={controller} withReconnect />}
                    onLayout={collapsingTitle.onTitleLayout}
                  />
                ),
                collapsing: collapsingTitle
              }}
            />
            <HostNoticeToast controller={controller} bottomBarHeight={bottomBarHeight} />
            <HostBottomBar controller={controller} onCoveredHeightChange={setBottomBarHeight} />
            <HostScreenOverlays controller={controller} />
            {botGroupEditor.sheets}
          </>
        ))}
    </View>
  )
}

const layout = StyleSheet.create({ hidden: { display: 'none' } })
