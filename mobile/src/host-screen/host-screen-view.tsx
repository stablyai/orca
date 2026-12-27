import { memo, useCallback, useEffect, useState, type ComponentProps } from 'react'
import { AccessibilityInfo, View } from 'react-native'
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
import { useHostScreenController, type HostScreenController } from './use-host-screen-controller'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { useMobileBotGroupEditor } from '../bots/use-mobile-bot-group-editor'
import { useThemedStyles } from '../theme/themed-styles'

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

  return (
    <View style={styles.container}>
      <SafeAreaView style={styles.topChromeSafeArea} edges={['top']}>
        <HostScreenHeader controller={controller} />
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

/** One press on a row of a list drawn elsewhere: held for its menu, or swiped for its Delete confirm. */
export type RowPress = { row: Worktree; hostId: string; computer?: string; swiped: boolean }

// Hand off to a bot opens a second sheet once the menu has closed, when Home pauses this one.
const NO_BOTS: [] = []

/** This screen's controller and row sheets without its list, for Home. */
export function HostRowSheets(props: {
  press: RowPress
  /** Pressed or showing something, and not yet closed. */
  open: boolean
  /** Nothing of this computer's shows or reads while another one's sheet is up. */
  paused: boolean
  bottomInset: number
  onOpenChange: (hostId: string, open: boolean) => void
  onRowTaken: (hostId: string, row: Worktree, taken: boolean) => void
}) {
  const { press, onOpenChange, onRowTaken } = props
  const { hostId } = press
  const controller = useHostScreenController({
    hostId,
    hidden: props.paused,
    onRowTaken: useCallback(
      (row: Worktree, taken: boolean) => onRowTaken(hostId, row, taken),
      [hostId, onRowTaken]
    )
  })
  const { actions, state } = controller
  const [opened, setOpened] = useState<RowPress | null>(null)
  if (opened !== press) {
    setOpened(press)
    // A press its computer's page already answered must not open here later.
    state.setActionTarget(props.open ? press.row : null)
    state.setConfirmDelete(props.open && press.swiped ? press.row : null)
  }
  const open =
    [
      state.actionTarget,
      actions.archiveTrustRequest,
      actions.archiveHookFailure,
      actions.deleteFailure
    ].some(Boolean) || state.actionError !== ''
  useEffect(() => onOpenChange(hostId, open), [hostId, onOpenChange, open])
  return (
    <>
      <HostScreenOverlays
        controller={{ ...controller, bots: NO_BOTS }}
        computer={press.computer}
        confirmOnly={press.swiped}
      />
      <HostNoticeToast controller={controller} bottomBarHeight={props.bottomInset} />
    </>
  )
}
