import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { ChatAgentWatchdogState } from '#shared/native-chat/agent-presence/chat-agent-watchdog-policy'

/** A pane shown as a chat whose agent Orca launched or recognized. */
export type ChatAgentWatchdogPane = {
  paneKey: string
  ptyId: string
  agent: TuiAgent
  sessionId: string | null
  transcriptPath?: string
  /** The launch recipe while the launch is still held; gone once the agent exits. */
  launchConfig?: SleepingAgentLaunchConfig
}

/** What survives an Orca restart for one chat pane. */
export type ChatAgentWatchdogRecord = {
  state: ChatAgentWatchdogState
  /** The terminal process the agent was last seen running in; a shell there later is its exit. */
  seenPtyId: string | null
  launchConfig?: SleepingAgentLaunchConfig
}

export type ChatAgentRestartOutcome = { ok: true } | { ok: false; reason: string }

/** An automatic restart's checks: `isCurrent` turns false once a user stop, a user restart or a newer fact outdates the
 *  attempt; `stillCurrent` also reads the terminal again, finding an agent the user started there by hand. No stop or
 *  launch may follow either turning false. */
export type ChatAgentRestartGuard = {
  isCurrent: () => boolean
  stillCurrent: () => Promise<boolean>
}

export type ChatAgentWatchdogDeps = {
  listChatPanes: () => ChatAgentWatchdogPane[]
  /** False until this run has listed every restored terminal; absent means it always has. */
  censusComplete?: () => boolean
  readForeground: (ptyId: string, agent: TuiAgent) => Promise<'agent' | 'shell' | 'unknown'>
  /** Names `agent` only for the agent's own process, never for another program in front. */
  readExactForeground?: (ptyId: string, agent: TuiAgent) => Promise<'agent' | 'shell' | 'unknown'>
  readOomKill: (sinceMs: number) => Promise<boolean>
  restart: (
    pane: ChatAgentWatchdogPane,
    record: ChatAgentWatchdogRecord,
    guard: ChatAgentRestartGuard
  ) => Promise<ChatAgentRestartOutcome>
  autoRestartEnabled: () => boolean
  save: (records: ReadonlyMap<string, ChatAgentWatchdogRecord>) => void
  publish: (paneKey: string, state: ChatAgentWatchdogState) => void
  now: () => number
  schedule: (run: () => void, delayMs: number) => () => void
}
