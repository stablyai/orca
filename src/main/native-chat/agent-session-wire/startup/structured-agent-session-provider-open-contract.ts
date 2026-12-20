import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentModelCatalogLiveListing } from '../../agent-model-catalog/agent-model-catalog-entry'
import type { AgentSessionCapabilities } from '../../../../shared/agent-session/capabilities/agent-session-capabilities'
import type { AgentSessionOptionsResult } from '../../../../shared/agent-session/options/protocol/agent-session-options-result'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

/** An adopted CLI session whose agent refused the saved permission mode and kept its enforced one. */
export type StructuredAgentSessionAdoptedPermission = {
  wanted: AgentChatPermissionMode
  enforced: AgentChatPermissionMode
  /** Whether the chat's saved mode should follow the enforced one. */
  save: boolean
}

export type StructuredAgentSessionProviderOpenInput = {
  sessionId: string
  fence: number
  acquisitionGeneration: string
  signal: AbortSignal
  /** The chat's saved permission pick now, which may be newer than the one this child launched with. */
  permissionMode?: () => AgentChatPermissionChoice | null
  /** True when a first-start Auto may fall back to Ask in place if the agent omits Auto. */
  allowAutoFallback?: boolean
  /** The proved account home this child runs under, when known. */
  accountHome?: AgentSessionAccountHome
}

export type StructuredAgentSessionProviderOpenResult = {
  /** Actual provider creation, independent of a head already committed by rewind. */
  newConversation?: boolean
  link?: AgentSessionProviderHandleLink
  reportedOptions: AgentSessionOptionsResult['current']
  /** Live steering mode reported by an agent whose steering command is discovered at runtime. */
  steering?: AgentSessionCapabilities['steering']
  catalogListing?: AgentModelCatalogLiveListing
  /** Set when an unavailable first-start Auto fell back to Ask during handshake. */
  permissionFallback?: 'ask'
  /** Set when an adopted CLI session's agent kept the mode it enforces instead of the saved one. */
  permissionAdopted?: StructuredAgentSessionAdoptedPermission
}

export type StructuredAgentSessionProviderOpen = (
  input: StructuredAgentSessionProviderOpenInput
) => Promise<StructuredAgentSessionProviderOpenResult>
