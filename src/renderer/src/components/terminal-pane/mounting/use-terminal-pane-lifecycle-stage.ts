import { useTerminalPaneStoreActions } from '../controller/use-terminal-pane-store-actions'
import { useTerminalPaneLifecycle } from '../controller/use-terminal-pane-lifecycle'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function useTerminalPaneLifecycleStage({
  tabSurface,
  paneHost,
  expansion,
  linkAction,
  chatOwner,
  paneProcess,
  titles,
  rename,
  layoutWrites,
  ptyCallbacks,
  chat,
  storeActions,
  config,
  launch,
  bannerActions,
  preferences,
  startupActions,
  persistence,
  titleActions,
  ptyBindings,
  expandActions,
  detachActions
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'expansion'
  | 'linkAction'
  | 'chatOwner'
  | 'paneProcess'
  | 'titles'
  | 'rename'
  | 'layoutWrites'
  | 'ptyCallbacks'
  | 'chat'
  | 'storeActions'
  | 'config'
  | 'launch'
  | 'bannerActions'
  | 'preferences'
  | 'startupActions'
  | 'persistence'
  | 'titleActions'
  | 'ptyBindings'
  | 'expandActions'
  | 'detachActions'
>) {
  const {
    cwd,
    useWorkspaceDefaultCwd,
    isActive,
    isActiveRef,
    isRendererVisible,
    isVisibleRef,
    tabId,
    worktreeId
  } = tabSurface
  const {
    containerRef,
    managerRef,
    paneCwdRef,
    paneKittyKeyboardModesRef,
    paneLastThemeModeRef,
    paneMode2031Ref,
    panePtyBindingsRef,
    paneTransportsRef,
    refreshMobileOverlays,
    replayingPanesRef,
    setPaneCount,
    setPaneLayoutRevision
  } = paneHost
  const { expandedStyleSnapshotRef } = expansion
  const { requestTerminalLinkAction } = linkAction
  const { onAgentExitedRef } = chatOwner
  const { handlePaneProcessDied, clearPaneProcessExit } = paneProcess
  const { paneTitlesRef, setPaneTitles } = titles
  const { setRenamingPaneId } = rename
  const { clearedScrollbackLeafIdsRef } = layoutWrites
  const { onPtyErrorClearedRef, onPtyErrorRef, onPtyRecoveryStateRef } = ptyCallbacks
  const { getTabWideAgentHintLeafIdRef } = chat
  const {
    consumeTabIssueCommandSplit,
    clearRuntimePaneTitle,
    clearTabPtyId,
    markTerminalBell,
    setRuntimePaneTitle,
    setTabCanExpandPane,
    setTabPaneExpanded,
    updateTabPtyId,
    updateTabTitle
  } = storeActions
  const { settings } = config
  const { initialLayoutRef, issueCommandSplit, startup } = launch
  const { showRestoredSessionBanner } = bannerActions
  const {
    effectiveMacOptionAsAlt,
    macOptionAsAltRef,
    requestOpenLinksInAppPreference,
    settingsRef,
    systemPrefersDark
  } = preferences
  const { dispatchNotification, onPtyExitRef, settleTabStartupCommand, setCacheTimerStartedAt } =
    startupActions
  const { persistLayoutSnapshot, suppressLayoutPersistRef } = persistence
  const { showPaneTitle } = titleActions
  const {
    clearExitedPanePtyLayoutBinding,
    clearExitedPanePtyLayoutBindingForLeaf,
    syncPanePtyLayoutBinding,
    syncPanePtyLayoutBindingForLeaf
  } = ptyBindings
  const { setExpandedPane, syncExpandedLayout, restructureWhileUnzoomed } = expandActions
  const { detachPaneToNewTab, beginExternalPaneDrag } = detachActions
  const { consumeSuppressedPtyExit, isPtyShutdownPending } = useTerminalPaneStoreActions()

  const mount = useTerminalPaneLifecycle({
    tabId,
    worktreeId,
    cwd,
    useWorkspaceDefaultCwd,
    startup,
    issueCommandSplit,
    consumeTabIssueCommandSplit,
    isActive,
    isVisible: isRendererVisible,
    systemPrefersDark,
    settings,
    settingsRef,
    requestOpenLinksInAppPreference,
    requestTerminalLinkAction,
    effectiveMacOptionAsAlt,
    effectiveMacOptionAsAltRef: macOptionAsAltRef,
    initialLayoutRef,
    clearedScrollbackLeafIdsRef,
    managerRef,
    getTabWideAgentHintLeafId: () => getTabWideAgentHintLeafIdRef.current(),
    containerRef,
    expandedStyleSnapshotRef,
    paneTransportsRef,
    paneCwdRef,
    paneMode2031Ref,
    paneKittyKeyboardModesRef,
    paneLastThemeModeRef,
    panePtyBindingsRef,
    replayingPanesRef,
    isActiveRef,
    isVisibleRef,
    onPtyExitRef,
    onAgentExitedRef,
    onPtyErrorRef,
    onPtyErrorClearedRef,
    onPaneProcessDied: handlePaneProcessDied,
    clearPaneProcessExit,
    onPtyRecoveryStateRef,
    clearTabPtyId,
    consumeSuppressedPtyExit,
    isPtyShutdownPending,
    updateTabTitle,
    setRuntimePaneTitle,
    clearRuntimePaneTitle,
    updateTabPtyId,
    markTerminalBell,
    onShowSessionRestoredBanner: showRestoredSessionBanner,
    dispatchNotification,
    setCacheTimerStartedAt,
    syncPanePtyLayoutBinding,
    syncPanePtyLayoutBindingForLeaf,
    clearExitedPanePtyLayoutBinding,
    clearExitedPanePtyLayoutBindingForLeaf,
    onStartupBound: settleTabStartupCommand,
    refreshMobileOverlays,
    setTabPaneExpanded,
    setTabCanExpandPane,
    setExpandedPane,
    syncExpandedLayout,
    restructureWhileUnzoomed,
    persistLayoutSnapshot,
    suppressLayoutPersistRef,
    showPaneTitle,
    setPaneTitles,
    paneTitlesRef,
    setRenamingPaneId,
    setPaneCount,
    setPaneLayoutRevision,
    beginExternalPaneDrag,
    detachPaneToNewTab
  })
  return { terminalMountPhase: mount.phase, terminalManager: mount.manager }
}
