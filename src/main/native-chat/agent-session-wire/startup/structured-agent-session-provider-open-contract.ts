import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionHostStatusPresentation } from '#shared/agent-session/view/agent-session-host-status-rows'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentModelCatalogLiveListing } from '../../agent-model-catalog/agent-model-catalog-entry'
import type { AgentSessionCapabilities } from '#shared/agent-session/capabilities/agent-session-capabilities'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
import type { AgentSessionProviderHandleLink } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

export type StructuredAgentSessionProviderOpenInput = {
  sessionId: string
  fence: number
  acquisitionGeneration: string
  signal: AbortSignal
  /** The chat's saved permission pick now, which may be newer than the one this child launched with. */
  permissionMode?: () => AgentChatPermissionChoice | null
  /** True when a first-start Auto may fall back to Ask in place if the agent omits Auto. */
  allowAutoFallback?: boolean
  /** Names the MCP servers handed over while the agent's session opens, then none once it answered. */
  onStartingMcpServers?: (names: readonly string[]) => void
  /** The proved account home this child runs under, when known. */
  accountHome?: AgentSessionAccountHome
}

export type StructuredAgentSessionProviderOpenResult = {
  /** Actual provider creation, independent of a head already committed by rewind. */
  newConversation?: boolean
  /** Which prompts can survive a live compaction on this connection. */
  promptAfterCompaction?: 'opening' | 'opening-or-launch'
  link?: AgentSessionProviderHandleLink
  /** A line for the transcript about `link`, saved in the same write, so neither exists alone. */
  linkNotice?: AgentSessionHostStatusPresentation
  /** `link` names a new copy of the saved conversation. Until `claim`, closing the agent deletes it;
   *  false means that already began, so the link must not be saved. `discard` deletes a claimed copy
   *  whose link was surely not saved. */
  unsavedCopy?: { claim: () => boolean; discard: () => Promise<void> }
  reportedOptions: AgentSessionOptionsResult['current']
  /** Live steering mode reported by an agent whose steering command is discovered at runtime. */
  steering?: AgentSessionCapabilities['steering']
  catalogListing?: AgentModelCatalogLiveListing
  /** First-start Auto fell back to Ask, or an adopted session enforced a stricter mode. */
  permissionFallback?: 'ask' | { from: AgentChatPermissionMode; to: AgentChatPermissionMode }
  /** Permission mode confirmed at the end of `open()` for adapters that apply mid-start picks
   *  during startup (e.g. Muse). `'unconfirmed'` prevents ready from assuming the launch mode. */
  startupPermissionMode?: AgentChatPermissionChoice | 'unconfirmed'
}

export type StructuredAgentSessionProviderOpen = (
  input: StructuredAgentSessionProviderOpenInput
) => Promise<StructuredAgentSessionProviderOpenResult>
