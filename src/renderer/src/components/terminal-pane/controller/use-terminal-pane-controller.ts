import type { TerminalPaneProps } from './terminal-pane-types'
import { useTerminalPaneFoundation } from './use-terminal-pane-foundation'
import { useTerminalPaneTitleState } from '../titles/use-terminal-pane-title-state'
import { useTerminalPaneChatState } from '../chat/use-terminal-pane-chat-state'
import { useTerminalPaneStoreBindings } from './use-terminal-pane-store-bindings'
import { useTerminalPaneStartupActions } from './use-terminal-pane-startup-actions'
import { useTerminalPaneLayoutPersistence } from '../layout/persistence/use-terminal-pane-layout-persistence'
import { useTerminalPaneLayoutBindings } from '../layout/ownership/use-terminal-pane-layout-bindings'
import { useHostPaneTitleSync } from '../titles/use-host-pane-title-sync'
import { useTerminalPaneCloseActions } from '../layout/close/use-terminal-pane-close-actions'
import { useTerminalPaneTabDetachActions } from '../layout/detach/use-terminal-pane-tab-detach-actions'
import { useTerminalPaneLifecycleStage } from '../mounting/use-terminal-pane-lifecycle-stage'
import { useTerminalPaneReconciliation } from './use-terminal-pane-reconciliation'
import { useTerminalPaneGlobalListeners } from './use-terminal-pane-global-listeners'
import { useTerminalPanePasteListeners } from '../input/paste/use-terminal-pane-paste-listeners'
import { useTerminalPaneTitleEffects } from './use-terminal-pane-title-effects'
import { useTerminalPaneContextActions } from './use-terminal-pane-context-actions'
import { useTerminalPaneMobileActions } from './use-terminal-pane-mobile-actions'
import { useTerminalPaneProjection } from './use-terminal-pane-projection'
import { useLayoutOwnerPaneTree } from '../layout/ownership/use-layout-owner-pane-tree'
import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneController(props: TerminalPaneProps): TerminalPaneGroups {
  const foundation = useTerminalPaneFoundation(props)
  const {
    tabSurface,
    paneHost,
    expansion,
    sshReconnect,
    linkAction,
    search,
    chatOwner,
    dialogs,
    errors,
    paneProcess
  } = foundation
  const { titles, rename, layoutWrites, ptyCallbacks } = useTerminalPaneTitleState({
    paneHost,
    sshReconnect,
    errors,
    paneProcess
  })
  const { savedTab, chat } = useTerminalPaneChatState({ tabSurface, paneHost, chatOwner, titles })
  const { storeActions, config, launch, restoredBanner } = useTerminalPaneStoreBindings({
    tabSurface,
    savedTab
  })
  const { bannerActions, quickCommands, preferences, startupActions } =
    useTerminalPaneStartupActions({
      tabSurface,
      paneHost,
      dialogs,
      errors,
      storeActions,
      config,
      launch,
      restoredBanner
    })
  const { persistence, titleActions } = useTerminalPaneLayoutPersistence({
    tabSurface,
    paneHost,
    expansion,
    titles,
    layoutWrites,
    savedTab,
    chat,
    storeActions,
    launch
  })
  const { ptyBindings, expandActions } = useTerminalPaneLayoutBindings({
    tabSurface,
    paneHost,
    expansion,
    storeActions,
    persistence
  })
  const closeActions = useTerminalPaneCloseActions({
    tabSurface,
    paneHost,
    dialogs,
    errors,
    storeActions,
    bannerActions,
    ptyBindings
  })
  const detachActions = useTerminalPaneTabDetachActions({ tabSurface, paneHost, persistence })
  const mount = useTerminalPaneLifecycleStage({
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
  })
  useHostPaneTitleSync({ paneHost, titles, savedTab, mount })
  const processExitActions = useTerminalPaneReconciliation({
    tabSurface,
    paneHost,
    expansion,
    linkAction,
    chatOwner,
    errors,
    paneProcess,
    ptyCallbacks,
    savedTab,
    storeActions,
    launch,
    bannerActions,
    startupActions,
    persistence,
    ptyBindings,
    expandActions,
    closeActions,
    mount
  })
  useLayoutOwnerPaneTree({
    tabSurface,
    paneHost,
    expansion,
    savedTab,
    storeActions,
    persistence,
    closeActions,
    mount
  })
  useTerminalPaneGlobalListeners({
    tabSurface,
    paneHost,
    expansion,
    search,
    rename,
    chat,
    config,
    launch,
    preferences,
    persistence,
    titleActions,
    expandActions,
    closeActions,
    mount
  })
  useTerminalPanePasteListeners({ tabSurface, paneHost, errors, config, mount })
  useTerminalPaneTitleEffects({
    tabSurface,
    paneHost,
    expansion,
    titles,
    rename,
    layoutWrites,
    storeActions,
    launch,
    restoredBanner,
    mount
  })
  const { renameActions, paneMenu } = useTerminalPaneContextActions({
    tabSurface,
    paneHost,
    expansion,
    dialogs,
    errors,
    titles,
    rename,
    config,
    quickCommands,
    persistence,
    titleActions,
    expandActions,
    closeActions
  })
  const paneActions = useTerminalPaneMobileActions({
    tabSurface,
    paneHost,
    expansion,
    errors,
    preferences,
    expandActions
  })
  const { appearance, activeView, chatView } = useTerminalPaneProjection({
    tabSurface,
    paneHost,
    sshReconnect,
    errors,
    savedTab,
    chat,
    config,
    launch,
    preferences,
    mount,
    paneMenu
  })
  return {
    ...foundation,
    titles,
    rename,
    layoutWrites,
    ptyCallbacks,
    savedTab,
    chat,
    storeActions,
    config,
    launch,
    restoredBanner,
    bannerActions,
    quickCommands,
    preferences,
    startupActions,
    persistence,
    titleActions,
    ptyBindings,
    expandActions,
    closeActions,
    detachActions,
    mount,
    processExitActions,
    renameActions,
    paneMenu,
    paneActions,
    appearance,
    activeView,
    chatView
  }
}

/** What TerminalPaneRecoveryPortals reads, flat. */
export type TerminalPaneController = Pick<
  TerminalPaneGroups['tabSurface'],
  'worktreeId' | 'isVisible' | 'isolatedPaneKey'
> &
  Pick<TerminalPaneGroups['paneHost'], 'paneTransportsRef'> &
  Pick<TerminalPaneGroups['errors'], 'setTerminalError' | 'setTerminalErrorsByPaneId'> &
  Pick<TerminalPaneGroups['paneProcess'], 'ptyRecoveryStatesByPaneId'> &
  Pick<TerminalPaneGroups['activeView'], 'managedPanes' | 'showSshReconnectOverlay'>
