import type { AgentSessionAccountHome } from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionMutationEnvelope } from '../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentId } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  StructuredAgentSessionResumeSource,
  StructuredAgentSessionFirstMessage
} from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCaller } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredAgentCliSourceEvidence } from '../../../../../native-chat/conversation-adoption/structured-agent-cli-source'
import type { NewChatTabPerson } from '../../../../../bots/team-share/teammate-rules'
import type { ChatAuthor } from './structured-agent-session-create-tab-person'

type StructuredCreateArgs = {
  runtime: OrcaRuntimeService
  seedSource?: 'chat' | 'configured'
  /** Installs the host lazily. */
  ensureHost: () => Promise<StructuredAgentSessionHost>
  envelope: AgentSessionMutationEnvelope
  worktree: string
  agent: StructuredAgentId
  caller: StructuredAgentSessionCaller
  /** Host-resolved override for a new bot conversation. */
  accountHome?: AgentSessionAccountHome
  /** Explicit picks override seed keys at rest; acquired in-process launches replace the seed. */
  optionsMode?: 'replace-model-selection'
  options?: Readonly<Record<string, string>>
  /** Use the caller-reserved tab id at publication; absent, derive the legacy id. */
  tabId?: string
  firstMessage?: StructuredAgentSessionFirstMessage
  userConversationName?: string
  beforeFirstMessage?: () => void | Promise<void>
  beforeDelivery?: () => boolean
}

export type PrepareStructuredSessionArgs = StructuredCreateArgs & {
  forkFrom?: { sessionId: string; throughItemId: string }
  resumeFrom?: StructuredAgentSessionResumeSource
  structuredAgentCliSourceEvidence?: StructuredAgentCliSourceEvidence
  atRest?: boolean
}

export type CreateStructuredSessionArgs = StructuredCreateArgs & {
  activate: boolean
  /** Create without starting the agent; its first message starts it. */
  atRest?: true
  /** Whom the chat's tab is for, decided by the creator. */
  person: NewChatTabPerson
  stampsActsFor?: true
  author?: ChatAuthor
  signal?: AbortSignal
}
