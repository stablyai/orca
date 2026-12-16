// Same-agent fresh session after the saved provider conversation can't be resumed.

// Older hosts lack agentSession.recreateProviderSession; clients hide Recreate session without it.
export const AGENT_SESSION_RECREATE_PROVIDER_SESSION_RUNTIME_CAPABILITY =
  'agent-session.recreate-provider-session.v1' as const

// Claude only for now: its sessions bind to the sign-in that wrote them.
const RECREATABLE_AGENTS: ReadonlySet<string> = new Set(['claude'])

/** Failures that leave the saved provider session unreachable while Orca's journal still has the chat. */
const RECREATE_FAILURE_KINDS: ReadonlySet<string> = new Set([
  'savedConversationMissing',
  'historyInOtherAccount'
])

export function agentSessionProviderSessionRecreatable(agent: string): boolean {
  return RECREATABLE_AGENTS.has(agent)
}

export function isAgentSessionRecreateFailureKind(kind: string | undefined): boolean {
  return kind !== undefined && RECREATE_FAILURE_KINDS.has(kind)
}

export type AgentSessionRecreateProviderSessionRefusal = 'unsupported' | 'busy' | 'noAccount'

export type AgentSessionRecreateProviderSessionResult =
  | { outcome: 'recreated' }
  | { outcome: 'refused'; reason: AgentSessionRecreateProviderSessionRefusal }
