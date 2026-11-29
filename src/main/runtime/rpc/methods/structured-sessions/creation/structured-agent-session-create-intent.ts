import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  captureStructuredAgentCliSource,
  type StructuredAgentCliSourceEvidence
} from '../../../../../native-chat/conversation-adoption/structured-agent-cli-source'
import { computeAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { AgentSessionMutationEnvelope } from '../../../../../../shared/agent-session/agent-session-wire'
import type {
  StructuredAgentSessionResumeSource,
  StructuredAgentSessionFirstMessage
} from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'

export type PrepareStructuredAgentSessionCreateRuntime = Pick<
  OrcaRuntimeService,
  'resolveStructuredAgentSessionCreateIntent'
> &
  Partial<
    Pick<OrcaRuntimeService, 'getAgentProviderSessionRows' | 'getStructuredAgentCliSourceRoute'>
  >

export type PrepareStructuredAgentSessionCreateHost = {
  deps: {
    store: Pick<StructuredAgentSessionHost['deps']['store'], 'getOperationRow'>
    agents: Pick<StructuredAgentSessionHost['deps']['agents'], 'definition'>
  }
}

export function resolveCreateCliSourceEvidence(
  runtime: PrepareStructuredAgentSessionCreateRuntime,
  resumeFrom: StructuredAgentSessionResumeSource | undefined,
  supplied: StructuredAgentCliSourceEvidence | undefined
): StructuredAgentCliSourceEvidence | undefined {
  if (supplied) {
    return supplied
  }
  const getCliRows = runtime.getAgentProviderSessionRows?.bind(runtime)
  const getCliRoute = runtime.getStructuredAgentCliSourceRoute?.bind(runtime)
  return resumeFrom?.cliSource && getCliRows && getCliRoute
    ? captureStructuredAgentCliSource(getCliRows, resumeFrom.cliSource, getCliRoute)
    : undefined
}

/** New creates keep the immutable client intent in the ledger; legacy creates keep attach identity. */
export function structuredAgentSessionCreateIntentFingerprint(params: {
  envelope: AgentSessionMutationEnvelope
  worktree: string
  workingDirectory?: string
  botId?: string
  agent: string
  forkFrom?: { sessionId: string; throughItemId: string }
  resumeFrom?: StructuredAgentSessionResumeSource
  tabId?: string
  firstMessage?: StructuredAgentSessionFirstMessage
  optionsMode?: 'replace-model-selection'
  options?: Readonly<Record<string, string>>
  userConversationName?: string
}): string {
  return computeAgentSessionPayloadFingerprint({
    method: 'agentSession.create',
    sessionId: params.envelope.sessionId,
    fields: {
      worktree: params.worktree,
      ...(params.workingDirectory ? { workingDirectory: params.workingDirectory } : {}),
      ...(params.botId ? { botId: params.botId } : {}),
      agent: params.agent,
      resumeFrom: params.resumeFrom,
      forkFrom: params.forkFrom,
      tabId: params.tabId,
      firstMessage: params.firstMessage,
      optionsMode: params.optionsMode,
      options: params.options,
      userConversationName: params.userConversationName
    }
  })
}
