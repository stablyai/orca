import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../orca-runtime'

export const NOW = 1_700_000_000_000
export const HOMES = {
  claude: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude-work' },
  codex: { variable: 'CODEX_HOME', path: '/home/dev/.codex-work' },
  gemini: { variable: 'GEMINI_CLI_HOME', path: '/home/dev/.gemini-work' },
  pi: { variable: 'PI_CODING_AGENT_DIR', path: '/home/dev/.pi-work' }
} as const

export const claudePast = (...nativeIds: string[]) =>
  nativeIds.map((nativeId) => ({ provider: 'claude', nativeId }))

/** A chat at rest whose active chain holds `nativeIds`. */
export function releasedChat(
  sessionId: string,
  provider: keyof typeof HOMES,
  nativeIds: readonly string[],
  overrides: Partial<AgentSessionRecord> = {}
): AgentSessionRecord {
  const lease = agentSessionLeaseFixture({
    sessionId,
    claimStatus: 'released',
    runtimeFence: 2,
    ownerProcess: null,
    reservedSpawnToken: null,
    provenHandleLinkId: null,
    handoffStage: null,
    handoffOperationId: null,
    unreconciled: false
  })
  return {
    ...agentSessionRecordFixture(lease),
    sessionId,
    provider,
    accountHome: HOMES[provider],
    providerHandleChain: nativeIds.map((nativeId, i) => ({
      linkId: `link-${sessionId}-${i}`,
      origin: i === 0 ? 'created' : 'resumed',
      mintedAtFence: 2,
      observedAt: NOW,
      handle:
        provider === 'claude'
          ? claudeProviderHandle(nativeId, null)
          : provider === 'codex'
            ? codexProviderHandle(nativeId)
            : { transport: `${provider}-acp`, agent: provider, nativeId }
    })),
    lease,
    ...overrides
  }
}

export function attachStoreHost(
  store: object,
  chats: Pick<StructuredAgentSessionHost['deps'], 'isWorkerChat' | 'resolveWorkspacePath'> & {
    adapter?: Partial<StructuredAgentSessionHost['deps']['adapter']>
  } = {},
  members: Partial<Pick<StructuredAgentSessionHost, 'savedContent'>> = {}
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only these host members.
  setStructuredAgentSessionHost({
    deps: { store, ...chats },
    hasSession: () => false,
    tabs: { isSessionTabVisible: () => false },
    serialize: (_id: string, work: () => unknown) => work(),
    mutations: { removeStatus: () => {} },
    ...members
  } as never)
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deleteOrcaChat reads only these runtime members.
export const deleteRuntime = {
  parts: {
    bots: { records: { list: () => [] } },
    events: { mobileNotifications: { reconcileStructuredQuestionAttention: () => {} } },
    orchestration: { getExistingOrchestrationDb: () => null },
    chatHost: { ensureStructuredAgentSessionHost: async () => {} },
    chats: { chatTabPeople: () => [] }
  }
} as unknown as OrcaRuntimeService
