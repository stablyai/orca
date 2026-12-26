import type { RuntimeTerminalClose } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeBrowser } from '../../browser/runtime-browser-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { Late } from '../../parts/late'
import type { ChatTabs } from '../../session-tabs/chat/chat-tabs-contract'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { SessionTabEdits } from '../../session-tabs/session-tab-edits-contract'
import type { ExplicitTabClose } from '../../session-tabs/terminal-retirement/explicit-tab-close'
import type { TerminalSurfaceRetirements } from '../../session-tabs/terminal-retirement/terminal-surface-retirements'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { TerminalStops } from '../../terminal/stop/terminal-stops-contract'
import type { MainSurfaces } from '../../terminal/surface/main-surfaces-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'

/** Closes tabs and panes, and retires the surfaces they leave. */
export type SessionTabClosing = {
  readonly terminalSurfaceRetirements: TerminalSurfaceRetirements
  readonly explicitTabClose: ExplicitTabClose

  /** `stillWanted`: asked at a main-owned pane's layout commit; false keeps the pane running. */
  closeTerminal(
    handle: string,
    options?: { stillWanted?: () => boolean }
  ): Promise<RuntimeTerminalClose>
}

export type SessionTabClosingDeps = {
  mainSurfaces: MainSurfaces
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  ptyHost: PtyHost
  sessions: SavedSessions
  browser: RuntimeBrowser
  layout: WorkspaceLayouts
  tabs: SessionTabLists
  tabEdits: SessionTabEdits
  chats: ChatTabs

  stops: Late<TerminalStops, 'coordinatorPanes'>
  workers: Late<AgentWorkers, 'workerExitProof'>
}

/** What the runtime service offers its callers from here. */
export const SESSION_TAB_CLOSING_API = [
  'canSaveMainLayout',
  'closeChatTabs',
  'closeMobileSessionTab',
  'closeTerminal',
  'closeTerminalSurfaceFromRenderer',
  'closeTerminalTab',
  'refuseUnattributedMobileSessionTabClose'
] as const
