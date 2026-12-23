import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import type { AgentHookInstallStatus } from './agent-hook-types'

export const AGENT_HOOK_NOTICE_CHANNEL = 'agentHooks:notice'

export type AgentHookEdit = {
  agents: TuiAgent[]
  enabled: boolean
  /** What the user changed: an agent's own switch (the default), the main switch, or Chat to CLI. */
  origin?: 'row' | 'master' | 'surface'
  /** Try again: main drops agents whose saved choice moved on, or an edit that never saved once hooks are off. */
  retry?: 'saved' | 'unsaved'
}

/** `on`: CLI hooks are live, at the first CLI hook or a global switch to CLI; `settled`: a switch to CLI or the main switch finished for these agents. */
export type AgentHookNotice =
  | { kind: 'on' }
  | ({ kind: 'settled'; failed: AgentHookInstallStatus[] } & Omit<AgentHookEdit, 'retry'>)
