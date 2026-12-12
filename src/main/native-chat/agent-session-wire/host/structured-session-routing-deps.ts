import type {
  ModelRoutingPolicy,
  ModelRoutingDecision
} from '../../../../shared/agent-accounts/model-routing-policy'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

export type StructuredSessionRoutingDeps = {
  modelRoutingDecision?: (decision: ModelRoutingDecision) => void
  modelRoutingPolicy?: () => ModelRoutingPolicy | undefined
  assertAccountCapacity?: (record: AgentSessionRecord) => Promise<AgentSessionAccountHome | null>
}
