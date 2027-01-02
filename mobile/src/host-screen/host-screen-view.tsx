import { memo, useCallback, useEffect, useState, type ComponentProps } from 'react'
import { AccessibilityInfo, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { TransientToast } from '../components/feedback/TransientToast'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useSerializedStoredState } from '../storage/use-serialized-stored-state'
import { DEFAULT_HOST_LIST_MODE, loadHostListMode, saveHostListMode } from './host-list-mode'
import { hostScreenStylesSheet as stylesSheet } from './host-screen-styles'
import { HostBottomBar } from './host-bottom-bar'
import { HostScreenHeader } from './host-screen-header'
import { HostScreenOverlays } from './host-screen-overlays'
import { HostSessionsList } from './sessions/HostSessionsList'
import { HostWorkspaceList } from './workspace-list/host-workspace-list'
import { useHostScreenController, type HostScreenController } from './use-host-screen-controller'
import type { OnRowPatched } from './workspace-actions/use-host-worktree-row-writes'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { useMobileBotGroupEditor } from '../bots/use-mobile-bot-group-editor'
import { useThemedStyles } from '../theme/themed-styles'
import { useSentWorkspaces } from '../new-workspace/sent/sent-workspaces'
import { SentWorkspaceTray } from '../new-workspace/sent/SentWorkspaceTray'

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
  const { noticeParam, routeNotice, dismissRouteNotice, state } = controller
  // The update notice takes this spot while it shows.
  const hidden = controller.hidden || controller.actions.hostUpdateFailure !== null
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
      } else if (noticeParam) {
        dismissRouteNotice(noticeParam)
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
    dismissRouteNotice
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
  const [sessionMenuActions, setSessionMenuActions] = useState<ActionSheetAction[]>([])
  const modeStore = useSerializedStoredState(
    DEFAULT_HOST_LIST_MODE,
    loadHostListMode,
    saveHostListMode
  )
  const { refresh: refreshMode } = modeStore
  useEffect(() => refreshMode(), [refreshMode])
  const listMode = modeStore.value
  const toggleListMode = useCallback(() => {
    const next = modeStore.value === 'sessions' ? 'workspaces' : 'sessions'
    modeStore.setValue(next)
    modeStore.persist(next)
  }, [modeStore])
  const botGroupEditor = useMobileBotGroupEditor(controller)
  const sent = useSentWorkspaces()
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

  const showingSessions = listMode === 'sessions'
  return (
    <View style={styles.container}>
      <SafeAreaView style={styles.topChromeSafeArea} edges={['top']}>
        <HostScreenHeader
          controller={controller}
          listMode={listMode}
          onToggleListMode={toggleListMode}
          sessionMenuActions={sessionMenuActions}
        />
      </SafeAreaView>
      {showingSessions ? (
        <HostSessionsList
          key={`sessions:${controller.hostId}`}
          controller={controller}
          bottomBarHeight={bottomBarHeight}
          onCoveredHeightChange={setBottomBarHeight}
          onMenuActionsChange={setSessionMenuActions}
        />
      ) : (
        <>
          <HostWorkspaceListWhenVisible
            // Each computer has its own first open.
            key={controller.hostId}
            hidden={controller.hidden}
            controller={controller}
            botGroupEditor={botGroupEditor}
            bottomBarHeight={bottomBarHeight}
          />
          <HostBottomBar controller={controller} onCoveredHeightChange={setBottomBarHeight} />
        </>
      )}
      <SentWorkspaceTray
        sent={sent}
        bottomInset={bottomBarHeight}
        overSearchBar
        hidden={controller.hidden}
        onOpen={controller.actions.navigateFromHostList}
        onEdit={controller.actions.openLauncherOn}
      >
        {(toastInset) => (
          <>
            <HostNoticeToast controller={controller} bottomBarHeight={toastInset} />
            <HostScreenOverlays controller={controller} bottomBarHeight={toastInset} />
          </>
        )}
      </SentWorkspaceTray>
      {botGroupEditor.sheets}
    </View>
  )
}

/** One press on a row of a list drawn elsewhere: held for its menu, or swiped for its Delete confirm. */
export type RowPress = { row: Worktree; hostId: string; computer?: string; swiped: boolean }

/** This screen's controller and row sheets without its list, for Home. */
export function HostRowSheets(props: {
  press: RowPress
  failureComputer?: string
  /** The press is still waiting for its sheet. */
  asked: boolean
  /** Nothing of this computer's shows or reads: another one's sheet is up, or the list is out of sight. */
  paused: boolean
  bottomInset: number
  onOpenChange: (hostId: string, open: boolean) => void
  onRowPatched: (hostId: string, ...patched: Parameters<OnRowPatched>) => ReturnType<OnRowPatched>
}) {
  const { press, paused, onOpenChange, onRowPatched } = props
  const { hostId } = press
  const controller = useHostScreenController({
    hostId,
    hidden: paused,
    onRowPatched: useCallback<OnRowPatched>(
      (...patched) => onRowPatched(hostId, ...patched),
      [hostId, onRowPatched]
    )
  })
  const { actions, state } = controller
  const [opened, setOpened] = useState<RowPress | null>(null)
  if (props.asked && !paused && opened !== press) {
    setOpened(press)
    state.setActionTarget(press.row)
    state.setConfirmDelete(press.swiped ? press.row : null)
  }
  const open =
    [
      state.actionTarget,
      actions.archiveTrustRequest,
      actions.hostUpdateFailure,
      actions.deleteFailure
    ].some(Boolean) || state.actionError !== ''
  // Told again for each press: one may land while something already shows.
  useEffect(() => onOpenChange(hostId, open), [hostId, onOpenChange, open, props.asked])
  return (
    <>
      <HostScreenOverlays
        controller={controller}
        bottomBarHeight={props.bottomInset}
        computer={press.computer}
        failureComputer={props.failureComputer}
        confirmOnly={press.swiped}
      />
      <HostNoticeToast controller={controller} bottomBarHeight={props.bottomInset} />
    </>
  )
}
