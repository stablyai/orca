import type { AgentHookInstallStatus } from './agent-hook-types'

export const AGENT_HOOK_NOTICE_CHANNEL = 'agentHooks:notice'
export const AGENT_HOOK_NOTICE_ACK = 'agentHooks:noticeAck'

/** `on`: CLI hooks are live, at the first CLI hook or a global switch to CLI; `failed`: that switch or turning hooks on failed for these agents. */
export type AgentHookNotice =
  | { kind: 'on'; noticeId?: string }
  | { kind: 'failed'; statuses: AgentHookInstallStatus[] }
