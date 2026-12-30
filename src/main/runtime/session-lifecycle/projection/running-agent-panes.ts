import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { readAgentPaneForeground } from './agent-pane-foreground-read'
import type { PaneRestarts } from '../pane-restarts-contract'

/** What says which agent and conversation a live terminal runs. */
export type RunningAgentPanes = {
  readonly ptys: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  paneKeyOf(pty: RuntimePtyWorktreeRecord): string | null
  statusRowsOf(paneKey: string): readonly AgentStatusIpcPayload[]
  savedSessionOf(
    pty: RuntimePtyWorktreeRecord,
    paneKey: string
  ): SleepingAgentSessionRecord | undefined
  isAgentTeamsLead(ptyId: string): boolean
  /** The cached foreground name, which costs no process scan. */
  foregroundName(ptyId: string): Promise<string | null> | undefined
  readonly restartRead: 'retry' | undefined
  readForeground(
    ptyId: string,
    agent: TuiAgent,
    move?: 'initial' | 'retry'
  ): ReturnType<typeof readAgentPaneForeground>
}

/** Restarting an agent in its own pane, and what holds that back. */
export type AgentPaneRestarts = {
  refusalBeforeStop(pty: RuntimePtyWorktreeRecord): string | null
  restart: PaneRestarts['restartAgentPaneInPlace']
  readUnsentText(ptyId: string): Promise<boolean | null>
  composerHoldsUnsentText(ptyId: string): boolean
  isPromptEditorOpen?(ptyId: string, afterMs?: number): Promise<boolean>
}
