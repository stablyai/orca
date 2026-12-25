import type { AgentJournalTypedBy } from '../../../../shared/agent-session/journal/agent-journal-typed-by'

export type StructuredAgentSessionCaller = {
  callerKey: string
  clientKind?: 'mobile' | 'runtime'
  /** Proven by the caller's transport, never inferred from an unnamed/runtime client. */
  userClient?: 'desktop' | 'mobile'
  /** Consent-owning paired desktop, including the authenticated parent of a delegated phone. */
  telemetryOwnerKey?: string
  readsOptionsWithoutModel?: boolean
  /** Whether this client can use `agent`; absent means it can use any. */
  readsAgent?: (agent: string) => boolean
  /** Proven transport typist for owner vs teammate checks on shared bots. */
  typedBy?: AgentJournalTypedBy
  /** True when the RPC call is acting under a teammate bot-share scope. */
  isBotShareCaller?: boolean
}
