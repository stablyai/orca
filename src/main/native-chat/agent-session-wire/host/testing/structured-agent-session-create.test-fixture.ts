import { computeAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import {
  hostTestAttachParams,
  HOST_TEST_SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import type { AgentSessionAttachParams } from '../../acquisition/structured-agent-session-attach'
import type { StructuredAgentSessionFirstMessage } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'

export function createTestParams(
  firstMessage?: StructuredAgentSessionFirstMessage,
  overrides: Partial<AgentSessionAttachParams> = {},
  sessionId = overrides.envelope?.sessionId ?? HOST_TEST_SESSION
): AgentSessionAttachParams {
  const params = hostTestAttachParams(null, { providerHandle: undefined, ...overrides })
  return {
    ...params,
    envelope: {
      ...params.envelope,
      sessionId,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.create',
        sessionId,
        fields: {
          worktree: `id:${params.location.workspaceId}`,
          agent: params.agent,
          firstMessage,
          options: params.options,
          tabId: params.surfaceTabId
        }
      })
    }
  }
}
