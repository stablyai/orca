import type {
  RuntimeTerminalClose,
  TerminalCloseClaim
} from '#shared/terminal/runtime/runtime-terminal-contracts'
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
import type {
  MobileSessionTabCloseOptions,
  MobileSessionTabCloseOutcome
} from './mobile-session-tab-close-outcome'

/** Closes tabs and panes, and retires the surfaces they leave. */
export type SessionTabClosing = {
  readonly terminalSurfaceRetirements: TerminalSurfaceRetirements
  readonly explicitTabClose: ExplicitTabClose

  closeTerminal(handle: string): Promise<RuntimeTerminalClose>
  stopClaimedTerminal(
    handle: string,
    claim: TerminalCloseClaim,
    incarnationId?: string
  ): Promise<RuntimeTerminalClose>
  closeMobileSessionTab(
    worktreeSelector: string,
    tabId: string,
    options: MobileSessionTabCloseOptions
  ): Promise<MobileSessionTabCloseOutcome>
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
