import type {
  DashboardRevealAgentArgs,
  DashboardSnapshot
} from '../../../shared/agent-status/presentation/dashboard-snapshot'
import type { BotBoardOpenArgs, BotBoardSnapshot } from '../../../shared/bots/bot-board-snapshot'
import type {
  TerminalPreviewConnectResult,
  TerminalPreviewDataPayload
} from '../../../shared/terminal/replay/terminal-preview'

export type DashboardApi = {
  openPopout: () => Promise<void>
  publishSnapshot: (snapshot: DashboardSnapshot) => Promise<void>
  getPopoutOpen: () => Promise<boolean>
  onPopoutOpenChanged: (callback: (open: boolean) => void) => () => void
  onSnapshotRequested: (callback: () => void) => () => void
  onRevealAgent: (callback: (args: DashboardRevealAgentArgs) => void) => () => void
  /** `explicit` only for a click on the card; watching an open dialog is a view. */
  onAckAgent: (callback: (paneKey: string, intent: 'view' | 'explicit') => void) => () => void
  requestSnapshot: () => Promise<void>
  onSnapshot: (callback: (snapshot: DashboardSnapshot) => void) => () => void
  revealAgent: (args: DashboardRevealAgentArgs) => Promise<void>
  ackAgent: (paneKey: string, intent: 'view' | 'explicit') => Promise<void>
  /** The Bots board's pop-out: the same relay, its own window and snapshot. */
  openBotPopout: () => Promise<void>
  closeBotPopout: () => Promise<void>
  /** From the pop-out: back to the in-window sheet. */
  reattachBotPopout: () => Promise<void>
  onOpenBotDashboard: (callback: () => void) => () => void
  publishBotSnapshot: (snapshot: BotBoardSnapshot) => Promise<void>
  getBotPopoutOpen: () => Promise<boolean>
  onBotPopoutOpenChanged: (callback: (open: boolean) => void) => () => void
  onBotSnapshotRequested: (callback: () => void) => () => void
  onOpenBot: (callback: (args: BotBoardOpenArgs) => void) => () => void
  requestBotSnapshot: () => Promise<void>
  onBotSnapshot: (callback: (snapshot: BotBoardSnapshot) => void) => () => void
  openBot: (args: BotBoardOpenArgs) => Promise<void>
}

export type TerminalPreviewApi = {
  onDeliveryChanged?: (listener: (available: boolean) => void) => () => void
  connect: (
    ptyId: string,
    opts?: { scrollbackRows?: number }
  ) => Promise<TerminalPreviewConnectResult>
  input: (ptyId: string, data: string) => Promise<boolean>
  /** Claims the PTY grid; returns the size actually in effect. */
  fit: (ptyId: string, cols: number, rows: number) => Promise<{ cols: number; rows: number } | null>
  ack: (ptyId: string, bytes: number, discarded?: true) => void | Promise<void>
  unsubscribe: (ptyId: string) => Promise<void>
  onData: (callback: (payload: TerminalPreviewDataPayload) => void) => () => void
}
