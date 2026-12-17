export type AgentIdentityEvidence<T> = {
  state: 'known' | 'unknown'
  value: T | null
  origin:
    | 'unknown'
    | 'stored-option'
    | 'execution-handover'
    | 'provider-report'
    | 'provider-confirmed-report'
    | 'launched-account'
    | 'owner-proven-native-handle'
  sourceObservedAt: number | null
}

export type AgentIdentityExecutionSnapshot = {
  fence: number
  reported: { model: string; observedAt: number; confirmed: boolean } | null
  applied: { model: string; observedAt: number; inputId: string | null } | null
}

export type AgentIdentityResult = {
  version: 1
  kind: 'chat'
  orcaSessionId: string
  currentLineageSessionId: string
  runtimeId: string
  hostId: string
  workspaceId: string
  engine: string
  observedAt: number
  callerAttestation: 'not-provided'
  lease: {
    live: boolean
    refusal: string | null
    ownershipFence: number
    ownerObservedAt: number
  }
  model: {
    selected: AgentIdentityEvidence<string>
    applied: AgentIdentityEvidence<string>
    reported: AgentIdentityEvidence<string>
    confirmed: AgentIdentityEvidence<string>
    appliedInputId: string | null
  }
  account: AgentIdentityEvidence<string>
  nativeSession: AgentIdentityEvidence<{ transport: string; agent: string; id: string }>
}
