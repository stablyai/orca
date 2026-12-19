import type {
  TrayAgentPanelAgentTarget,
  TrayAgentPanelMenuAction,
  TrayAgentPanelRevealIntent,
  TrayAgentPanelState,
  TrayAgentPanelWorktreeTarget
} from '../../../shared/tray-agent-panel/tray-agent-panel-ipc'

export type TrayPanelApi = {
  /** Panel window only: null from any other window. */
  getState: () => Promise<TrayAgentPanelState | null>
  onState: (callback: (state: TrayAgentPanelState) => void) => () => void
  revealAgent: (target: TrayAgentPanelAgentTarget) => Promise<void>
  openWorktree: (target: TrayAgentPanelWorktreeTarget) => Promise<void>
  setProjectCollapsed: (projectKey: string, collapsed: boolean) => Promise<void>
  runMenuAction: (action: TrayAgentPanelMenuAction) => Promise<void>
  reportHeight: (height: number) => Promise<void>
  close: () => Promise<void>
  /** Main window: whether the panel is showing (unread verdicts are published only then). */
  isOpen: () => Promise<boolean>
  onOpenChanged: (callback: (open: boolean) => void) => () => void
  /** Main window: a panel click to carry out. */
  onReveal: (callback: (intent: TrayAgentPanelRevealIntent) => void) => () => void
  /** Main window: the click that arrived before this window existed. */
  consumePendingReveal: () => Promise<TrayAgentPanelRevealIntent | null>
}
