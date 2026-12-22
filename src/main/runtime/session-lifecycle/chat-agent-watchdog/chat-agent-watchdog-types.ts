import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { SleepingAgentLaunchConfig } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ChatAgentWatchdogState } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'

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

export type ChatAgentWatchdogDeps = {
  listChatPanes: () => ChatAgentWatchdogPane[]
  readForeground: (ptyId: string, agent: TuiAgent) => Promise<'agent' | 'shell' | 'unknown'>
  readOomKill: (sinceMs: number) => Promise<boolean>
  /** `isCurrent` turns false once a user stop or newer fact outdates this attempt: no launch may follow it. */
  restart: (
    pane: ChatAgentWatchdogPane,
    record: ChatAgentWatchdogRecord,
    isCurrent: () => boolean
  ) => Promise<ChatAgentRestartOutcome>
  autoRestartEnabled: () => boolean
  save: (records: ReadonlyMap<string, ChatAgentWatchdogRecord>) => void
  publish: (paneKey: string, state: ChatAgentWatchdogState) => void
  now: () => number
  schedule: (run: () => void, delayMs: number) => () => void
}
