import type { AgentHookInstallStatus, AgentHookTarget } from './agent-hook-types'

export const AGENT_HOOK_NOTICE_CHANNEL = 'agentHooks:notice'

/** `on`: CLI hooks are live, at the first CLI hook or a global switch to CLI; `settled`: a switch to CLI or turning hooks on finished for these agents. */
export type AgentHookNotice =
  | { kind: 'on' }
  | {
      kind: 'settled'
      agents: AgentHookTarget[]
      failed: AgentHookInstallStatus[]
      explicit: boolean
    }
