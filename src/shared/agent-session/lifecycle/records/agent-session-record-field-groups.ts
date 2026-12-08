import type { AgentSessionInstructionPolicyField } from '../../agent-session-instruction-policy'
import type { AgentSessionProviderSwitchFields } from '../provider-switch/agent-session-provider-switch'

/** Optional field groups a session record carries beside its own fields. */
export type AgentSessionRecordFieldGroups = AgentSessionProviderSwitchFields &
  AgentSessionInstructionPolicyField
