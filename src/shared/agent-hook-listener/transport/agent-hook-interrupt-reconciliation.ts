import type { AgentInterruptInputIntent } from '../../agent-status/lifecycle/agent-interrupt-intent'
import type { AgentProviderSessionMetadata } from '../../agent-session/lifecycle/agent-session-resume'

export const AGENT_HOOK_INFER_INTERRUPT_METHOD = 'agent_hook.inferInterrupt' as const

type RemoteAgentInterruptRequest = {
  paneKey: string
  hostTurnRevision: string
  launchToken?: string
  providerSession: AgentProviderSessionMetadata
  intent: AgentInterruptInputIntent
}

export type RemoteAgentInterruptDispatch = {
  connectionId: string
  request: RemoteAgentInterruptRequest
}

export function normalizeHostTurnRevision(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined
}
