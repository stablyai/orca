// A local host that runs cloud chats, with one chat's cloud workers switch set, for fixtures.
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import type { AgentSessionCloudWorkers } from '../../../shared/agent-session/lifecycle/records/agent-session-person-choices'
import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import { AGENT_SESSION_CLOUD_WORKERS_RUNTIME_CAPABILITY } from '../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'

export function stubCloudWorkers(sessionId: string, cloudWorkers: AgentSessionCloudWorkers): void {
  setLocalRuntimeCapabilitiesForTests([AGENT_SESSION_CLOUD_WORKERS_RUNTIME_CAPABILITY])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed's live map, written as a host update would.
  const snapshot = getStructuredAgentSessionStatusFeed({ kind: 'local' }).getSnapshot() as Map<
    string,
    AgentSessionStatusSummary
  >
  snapshot.set(sessionId, {
    sessionId,
    workspaceId: 'fixture',
    agent: 'claude',
    status: 'idle',
    latestPrompt: '',
    updatedAt: 0,
    cloudWorkers
  })
}
