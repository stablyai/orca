// Same-agent fresh session after the saved provider conversation can't be resumed.

import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from './agent-session-provider-switch'

// Older hosts lack agentSession.recreateProviderSession; clients hide Recreate session without it.
export const AGENT_SESSION_RECREATE_PROVIDER_SESSION_RUNTIME_CAPABILITY =
  'agent-session.recreate-provider-session.v1' as const

// Status row the host writes on recreate; like the harness-switched divider, history before it is the old provider session.
export const AGENT_SESSION_PROVIDER_RECREATED_PRESENTATION = 'provider-recreated' as const

/** True for the harness-switched divider and the recreate row: rows before them belong to an earlier provider session. */
export function isAgentSessionProviderSessionBoundary(body: {
  kind: string
  presentation?: string
}): boolean {
  return (
    body.kind === 'status' &&
    (body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION ||
      body.presentation === AGENT_SESSION_PROVIDER_RECREATED_PRESENTATION)
  )
}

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
