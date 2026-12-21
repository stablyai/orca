import type { AgentHookInstallStatus } from './agent-hook-types'

export const AGENT_HOOK_NOTICE_CHANNEL = 'agentHooks:notice'

/** `on`: CLI hooks were set up, at a first CLI launch or a global switch to CLI; `failed`: that first launch's install failed. */
export type AgentHookNotice = { kind: 'on' } | { kind: 'failed'; status: AgentHookInstallStatus }
