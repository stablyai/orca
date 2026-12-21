export const AGENT_HOOK_NOTICE_CHANNEL = 'agentHooks:notice'

/** CLI hooks are live, at the first CLI hook or a global switch to CLI. */
export type AgentHookNotice = { kind: 'on' }
