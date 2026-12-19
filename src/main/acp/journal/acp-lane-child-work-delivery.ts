import type { StructuredAgentSessionChildWorkProducer } from '../../native-chat/agent-session-wire/observations/structured-agent-session-subagent-rows'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  createProviderTimelineAssembler,
  type ProviderTimelineAssembler
} from '../../native-chat/agent-session-timeline/provider-timeline-assembler'
import type { McpServer } from '../generated/acp-protocol.generated'
import {
  acpLaneItemCloseHandler,
  createAcpToolCallCloseHandler,
  type AcpToolAppMetaTracker
} from '../mcp-apps/acp-mcp-apps'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { AcpStructuredLaneDeps } from './acp-structured-lane'

export function createAcpLaneAssembler(
  deps: AcpStructuredLaneDeps,
  appMeta: AcpToolAppMetaTracker,
  isLive: () => boolean
): ProviderTimelineAssembler {
  return createProviderTimelineAssembler({
    sink: deps.sink,
    sessionId: deps.sessionId,
    agent: deps.agent,
    generation: deps.generation,
    ...(deps.requestGeneration ? { requestGeneration: deps.requestGeneration } : {}),
    namespace: deps.providerSessionId,
    ...acpLaneItemCloseHandler(appMeta, isLive, deps.onToolCallClosed)
  })
}

export function acpLaneChildWorkDelivery(
  deps: AcpStructuredSessionAdapterDeps,
  sessionId: string,
  producer?: StructuredAgentSessionChildWorkProducer & StructuredAgentSessionEventSink,
  mcpServers?: readonly McpServer[]
): Pick<AcpStructuredLaneDeps, 'onChildWorkEvidence' | 'onChildWorkFailure' | 'onToolCallClosed'> {
  return {
    onChildWorkEvidence: (evidence) => deps.onChildWorkEvidence?.(sessionId, evidence, producer),
    onChildWorkFailure: (error) =>
      deps.logger?.error('publishing ACP child work failed', {
        scope: 'acp-child-work',
        sessionId,
        error
      }),
    onToolCallClosed: createAcpToolCallCloseHandler(
      producer,
      sessionId,
      deps.mcpAppRelay,
      mcpServers
    )
  }
}
