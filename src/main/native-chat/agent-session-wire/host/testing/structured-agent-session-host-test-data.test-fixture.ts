import { codexProviderHandle } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../testing/agent-session-record-test-fixture'
import { agentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentJournalItemBody } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type {
  AgentSessionRecord,
  AgentSessionExecutionLocation
} from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { structuredAgentSessionSendBody } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  attachFingerprintFields,
  type AgentSessionAttachParams
} from '../../acquisition/structured-agent-session-attach'

export const HOST_TEST_NOW = 1_800_000_000_000
export const HOST_TEST_SESSION = 'session-alpha'
export const HOST_TEST_THREAD = '019fd532-7c11-7a90-b6de-4e1a2c3d5f60'

export const HOST_TEST_LOCATION: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'workspace-1',
  workspaceKind: 'git-worktree'
}

let operations = 0

export function resetHostTestOperationIds(): void {
  operations = 0
}

export function hostTestOperationId(): string {
  operations += 1
  return `${HOST_TEST_NOW}-${operations.toString(16).padStart(32, '0')}`
}

export function hostTestMessage(text: string): ReturnType<typeof structuredAgentSessionSendBody> {
  return { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
}

export function hostTestAttachParams(
  expectedRuntimeFence: number | null,
  overrides: Partial<AgentSessionAttachParams> = {}
): AgentSessionAttachParams {
  const params: AgentSessionAttachParams = {
    envelope: overrides.envelope ?? {
      sessionId: HOST_TEST_SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence,
      payloadFingerprint: '0'.repeat(64)
    },
    location: HOST_TEST_LOCATION,
    provider: 'codex',
    agent: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
    runtimeKind: 'native',
    providerHandle: { kind: 'codex', threadId: HOST_TEST_THREAD },
    ...overrides
  }
  return {
    ...params,
    envelope: {
      ...params.envelope,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.attach',
        sessionId: params.envelope.sessionId,
        fields: attachFingerprintFields(params)
      })
    }
  }
}

export function hostTestSendParams(text: string, clientOperationId = hostTestOperationId()) {
  const body = hostTestMessage(text)
  return {
    envelope: {
      sessionId: HOST_TEST_SESSION,
      clientOperationId,
      expectedRuntimeFence: 1,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.send',
        sessionId: HOST_TEST_SESSION,
        fields: { body }
      })
    },
    body
  }
}

export function hostTestRestingOptionsJournal(
  items: AgentJournalItemBody[] = [],
  wroteBeforeOpen = false
) {
  return {
    reads: {
      optionsContext: async () => ({ floor: null, goalSource: { goal: null, row: null } })
    },
    inputOrder: { hasInputs: () => false },
    visitItems: (visit: (itemId: string, sequence: number, body: AgentJournalItemBody) => void) =>
      items.forEach((body, index) => visit(`item-${index}`, index + 1, body)),
    wroteBeforeOpen: () => wroteBeforeOpen,
    submissions: () => []
  }
}

export function hostTestRestingOptionsRecord(sessionId = 'session-1'): AgentSessionRecord {
  return agentSessionRecordFixture({
    sessionId,
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/homes/a' },
    providerHandleChain: [],
    location: { executionHostId: 'local', wslDistro: null },
    options: {}
  })
}

export function hostTestOptionsReadStore(record: () => AgentSessionRecord) {
  return {
    getRecord: record,
    getConversation: () => agentSessionConversationView(record()),
    requireWritableRecord: record
  }
}

export const HOST_TEST_RESTING_OPTIONS_CREATED_LINKS = [
  {
    origin: 'created',
    linkId: 'link-1',
    mintedAtFence: 1,
    observedAt: 1,
    handle: codexProviderHandle('provider-session-1')
  }
] satisfies AgentSessionRecord['providerHandleChain']

export function hostTestCatalogReadOperation() {
  const controller = new AbortController()
  return {
    retirement: 0,
    controller,
    signal: controller.signal,
    current: () => !controller.signal.aborted
  }
}
