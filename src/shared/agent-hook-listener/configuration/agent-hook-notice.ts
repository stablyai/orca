import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import type { AgentHookWriteTarget } from './agent-hook-consent'
import type { AgentHookInstallStatus } from './agent-hook-types'

export const AGENT_HOOK_NOTICE_CHANNEL = 'agentHooks:notice'

export type AgentHookNoticeSource = 'first_launch'

export type AgentHookEdit = {
  agents: TuiAgent[]
  enabled: boolean
  origin?: 'row' | 'master'
  /** Try again: main drops agents whose saved choice moved on, or an edit that never saved once hooks are off. */
  retry?: 'saved' | 'unsaved'
}

export type AgentHookNotice =
  | { kind: 'on'; source: AgentHookNoticeSource; agent: AgentHookWriteTarget }
  | ({ kind: 'settled'; failed: AgentHookInstallStatus[] } & Omit<AgentHookEdit, 'retry'>)
