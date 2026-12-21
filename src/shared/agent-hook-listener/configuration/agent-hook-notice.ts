import type { AgentHookInstallStatus } from './agent-hook-types'

export const AGENT_HOOK_NOTICE_CHANNEL = 'agentHooks:notice'

/** `on`: CLI hooks are live, at the first CLI hook or a global switch to CLI; `failed`: an install failed before the first CLI hook. */
export type AgentHookNotice = { kind: 'on' } | { kind: 'failed'; status: AgentHookInstallStatus }
