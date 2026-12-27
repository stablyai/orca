import type { useTerminalPaneChatState } from '../chat/use-terminal-pane-chat-state'
import type { useTerminalPaneCloseActions } from '../layout/close/use-terminal-pane-close-actions'
import type { useTerminalPaneTabDetachActions } from '../layout/detach/use-terminal-pane-tab-detach-actions'
import type { useTerminalPaneLayoutBindings } from '../layout/ownership/use-terminal-pane-layout-bindings'
import type { useTerminalPaneLayoutPersistence } from '../layout/persistence/use-terminal-pane-layout-persistence'
import type { useTerminalPaneLifecycleStage } from '../mounting/use-terminal-pane-lifecycle-stage'
import type { useTerminalPaneTitleState } from '../titles/use-terminal-pane-title-state'
import type { useTerminalPaneContextActions } from './use-terminal-pane-context-actions'
import type { useTerminalPaneFoundation } from './use-terminal-pane-foundation'
import type { useTerminalPaneMobileActions } from './use-terminal-pane-mobile-actions'
import type { useTerminalPaneProcessExitActions } from './use-terminal-pane-process-exit-actions'
import type { useTerminalPaneProjection } from './use-terminal-pane-projection'
import type { useTerminalPaneStartupActions } from './use-terminal-pane-startup-actions'
import type { useTerminalPaneStoreBindings } from './use-terminal-pane-store-bindings'

type TitleState = ReturnType<typeof useTerminalPaneTitleState>
type ChatState = ReturnType<typeof useTerminalPaneChatState>
type StoreBindings = ReturnType<typeof useTerminalPaneStoreBindings>
type StartupActions = ReturnType<typeof useTerminalPaneStartupActions>
type LayoutPersistence = ReturnType<typeof useTerminalPaneLayoutPersistence>
type LayoutBindings = ReturnType<typeof useTerminalPaneLayoutBindings>
type ContextActions = ReturnType<typeof useTerminalPaneContextActions>
type Projection = ReturnType<typeof useTerminalPaneProjection>

/** The pane's named groups; each hook and view picks the ones it uses. */
export type TerminalPaneGroups = ReturnType<typeof useTerminalPaneFoundation> & {
  titles: TitleState['titles']
  rename: TitleState['rename']
  layoutWrites: TitleState['layoutWrites']
  ptyCallbacks: TitleState['ptyCallbacks']
  savedTab: ChatState['savedTab']
  chat: ChatState['chat']
  storeActions: StoreBindings['storeActions']
  config: StoreBindings['config']
  launch: StoreBindings['launch']
  restoredBanner: StoreBindings['restoredBanner']
  bannerActions: StartupActions['bannerActions']
  quickCommands: StartupActions['quickCommands']
  preferences: StartupActions['preferences']
  startupActions: StartupActions['startupActions']
  persistence: LayoutPersistence['persistence']
  titleActions: LayoutPersistence['titleActions']
  ptyBindings: LayoutBindings['ptyBindings']
  expandActions: LayoutBindings['expandActions']
  closeActions: ReturnType<typeof useTerminalPaneCloseActions>
  detachActions: ReturnType<typeof useTerminalPaneTabDetachActions>
  mount: ReturnType<typeof useTerminalPaneLifecycleStage>
  processExitActions: ReturnType<typeof useTerminalPaneProcessExitActions>
  renameActions: ContextActions['renameActions']
  paneMenu: ContextActions['paneMenu']
  paneActions: ReturnType<typeof useTerminalPaneMobileActions>
  appearance: Projection['appearance']
  activeView: Projection['activeView']
  chatView: Projection['chatView']
}
