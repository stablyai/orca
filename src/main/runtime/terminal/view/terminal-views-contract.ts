import type { RuntimeTerminalDriverState } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeCommands } from '../../construction/runtime-commands-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { Late } from '../../parts/late'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { RuntimeTerminalDriverController } from '../driver/runtime-terminal-driver-controller'
import type { MobileDisplayModes } from '../layout/mobile-display-modes'
import type { RemoteDesktopTerminalFloor } from '../layout/remote-desktop-terminal-floor'
import type { TerminalSizeControl } from '../layout/terminal-size-control'
import type { PtyHost } from '../lifecycle/pty-host-contract'
import type { HeadlessScreens } from '../output/headless-screens-contract'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { RuntimeTerminalViewSubscribers } from './runtime-terminal-view-subscribers'

/** Who watches a terminal, who drives it, and what size it has. */
export type TerminalViews = {
  readonly terminalViewSubscribers: RuntimeTerminalViewSubscribers
  readonly terminalDrivers: RuntimeTerminalDriverController
  readonly remoteDesktopFloor: RemoteDesktopTerminalFloor
  readonly mobileDisplayModes: MobileDisplayModes
  readonly terminalSizes: TerminalSizeControl

  /** Headless and phone replies share the per-agent reply policy desktop applies in its renderer. */
  shouldForwardTerminalQueryReply(ptyId: string, reply: string): boolean
  /** Capture reply ownership synchronously at ingestion; never re-read it when the queued write runs. */
  shouldAnswerQueriesForLiveChunk(ptyId: string): boolean
  /** Drops a phone or remote fit and tells the window and clients the desktop size is back. */
  releaseFit(ptyId: string): void
  getDriver(ptyId: string): RuntimeTerminalDriverState
}

export type TerminalViewsDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  ptyHost: PtyHost
  sessions: SavedSessions
  screens: HeadlessScreens
  agents: PaneAgents

  layout: Late<WorkspaceLayouts, 'applyLayoutCommand'>
  commands: Late<RuntimeCommands, 'files'>
}

/** What the runtime service offers its callers from here. */
export const TERMINAL_VIEWS_API = [
  'answerYieldedTerminalQueries',
  'applyMobileDisplayMode',
  'beginMobileInputFloor',
  'canReleaseMobilePresence',
  'claimRemoteDesktopHost',
  'flushPaneGrids',
  'getAllTerminalDrivers',
  'getAllTerminalFitOverrides',
  'getDriver',
  'getLayout',
  'getMobileAutoRestoreFitMs',
  'getMobileDisplayMode',
  'getRemoteDesktopFitHold',
  'getTerminalAttention',
  'getTerminalFitOverride',
  'handleMobileSubscribe',
  'handleMobileUnsubscribe',
  'hasRawTerminalViewSubscriber',
  'hasRemoteTerminalViewSubscriber',
  'hasTerminalViewer',
  'isHostPaneTerminalQueryOwner',
  'isMobileSubscriberActive',
  'isMobileTerminalQueryReplyAuthority',
  'isRemoteDesktopResizeDriven',
  'isResizeSuppressed',
  'isSoleRemoteTerminalQueryOwner',
  'markMobileActor',
  'notePaneStartGrid',
  'noteRemoteDesktopHostInput',
  'onClientDisconnected',
  'onExternalPtyResize',
  'onRemoteTerminalViewPresenceChanged',
  'readTerminalClientUse',
  'reclaimTerminalForDesktop',
  'recordRemoteDesktopHostReclaimTarget',
  'recordRendererGeometry',
  'refreshRemoteDesktopViewer',
  'registerRawTerminalViewSubscriber',
  'registerRemoteTerminalViewSubscriber',
  'resizeForClient',
  'setMobileAutoRestoreFitMs',
  'setMobileDisplayMode',
  'shouldForwardTerminalQueryReply',
  'subscribeToDriverChanges',
  'subscribeToFitOverrideChanges',
  'subscribeToTerminalResize',
  'unregisterRemoteDesktopViewer',
  'unregisterRemoteDesktopViewers',
  'updateMobileSubscriberViewport',
  'updateMobileViewport',
  'updateRemoteDesktopViewer'
] as const
