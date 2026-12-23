import { vi } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  AiVaultListResult,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredProviderSessionOwnership } from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { DeletedChats } from '../../native-chat/chat-deletion/deleted-chats'
import type { AgentSessionConversationKeys } from '../../runtime/agent-session/records/agent-session-conversation-key-index'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

export const PROVIDER_SESSION = '019fd532-7c11-7a90-b6de-4e1a2c3d5f60'

export function installOwnership(
  overrides: Partial<Omit<StructuredProviderSessionOwnership, 'role' | 'key'>> & {
    handle?: AgentSessionProviderHandle
    accountHome?: AgentSessionRecord['accountHome']
    acquiredAccount?: AgentSessionRecord['acquiredAccount']
    lastTurn?: AgentSessionRecord['lastTurn']
    resolveWorkspacePath?: (workspaceId: string) => Promise<string>
  } = {}
): void {
  const {
    handle,
    accountHome,
    acquiredAccount,
    lastTurn,
    resolveWorkspacePath,
    ...ownershipOverrides
  } = overrides
  const ownership: Omit<StructuredProviderSessionOwnership, 'role' | 'key'> = {
    sessionId: 'session-alpha',
    workspaceId: 'workspace-1',
    provider: handle?.agent ?? 'codex',
    wslDistro: null,
    providerSessionId: PROVIDER_SESSION,
    leaseNeverAcquired: false,
    ownerObservation: agentSessionConversationView(agentSessionRecordFixture()).ownerObservation,
    ...ownershipOverrides
  }
  const fixture = agentSessionRecordFixture(
    agentSessionLeaseFixture({ sessionId: ownership.sessionId })
  )
  const record: AgentSessionRecord = {
    ...fixture,
    sessionId: ownership.sessionId,
    accountHome: accountHome ?? fixture.accountHome,
    location: {
      ...fixture.location,
      workspaceId: ownership.workspaceId,
      wslDistro: ownership.wslDistro
    },
    ...(ownership.launchDirectory ? { launchDirectory: ownership.launchDirectory } : {}),
    provider: ownership.provider,
    providerHandleChain: [
      {
        ...fixture.providerHandleChain[0]!,
        handle:
          handle ??
          (ownership.provider === 'claude'
            ? claudeProviderHandle(ownership.providerSessionId, null)
            : codexProviderHandle(ownership.providerSessionId))
      }
    ],
    ...(ownership.conversationName ? { conversationName: ownership.conversationName } : {}),
    ...(acquiredAccount === undefined ? {} : { acquiredAccount }),
    ...(lastTurn ? { lastTurn } : {})
  }
  const view = {
    ...agentSessionConversationView(record),
    leaseNeverAcquired: ownership.leaseNeverAcquired,
    ownerObservation: ownership.ownerObservation
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ownership read touches only `deps.store.listConversations`, `conversationsKeyedBy`, `getRecord`, `hostId` and optional `resolveWorkspacePath`; the rest of the host is never reached.
  setStructuredAgentSessionHost({
    deps: {
      ...(resolveWorkspacePath ? { resolveWorkspacePath } : {}),
      store: {
        hostId: record.lease.ownerProcess?.hostId ?? 'local',
        getRecord: (sessionId: string) => (sessionId === record.sessionId ? record : null),
        getConversation: (sessionId: string) => (sessionId === view.sessionId ? view : null),
        listConversations: () => [view],
        conversationsKeyedBy: (keys: AgentSessionConversationKeys, key: string) =>
          keys(view).includes(key) ? [view] : []
      }
    }
  } as never)
}

export function installCopyingChat(
  handle: AgentSessionProviderHandle,
  copy: StructuredAgentSessionAdapter['copyConversation'],
  otherRecords: AgentSessionRecord[] = []
): void {
  const lease = { ...agentSessionLeaseFixture(), sessionId: 'chat-1' }
  const fixture = agentSessionRecordFixture(lease)
  const record = {
    ...fixture,
    sessionId: 'chat-1',
    provider: handle.agent,
    location: { ...fixture.location, workspaceId: 'workspace-1' },
    providerHandleChain: [{ ...fixture.providerHandleChain[0]!, handle }],
    lease
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a copy reads only `deps.store` and `deps.adapter.copyConversation`; the rest of the host is never reached.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        listRecords: () => [record, ...otherRecords],
        listConversations: () => [record, ...otherRecords].map(agentSessionConversationView),
        conversationsKeyedBy: (keys: AgentSessionConversationKeys, key: string) =>
          [record, ...otherRecords]
            .map(agentSessionConversationView)
            .filter((view) => keys(view).includes(key)),
        selectWritableRecord: () => ({ kind: 'writable', record }),
        requireWritableRecord: () => record,
        getRecord: (sessionId: string) => (sessionId === record.sessionId ? record : null)
      },
      adapter: { copyConversation: copy }
    }
  } as never)
}

/** A live Codex chat whose chain held `threadIds` in order; the last is its head. */
export function codexChatHolding(sessionId: string, threadIds: string[]): AgentSessionRecord {
  const lease = { ...agentSessionLeaseFixture(), sessionId }
  const fixture = agentSessionRecordFixture(lease)
  return {
    ...fixture,
    sessionId,
    provider: 'codex',
    providerHandleChain: threadIds.map((threadId, index) => ({
      ...fixture.providerHandleChain[0]!,
      linkId: `${sessionId}-${index}`,
      handle: codexProviderHandle(threadId)
    })),
    lease
  }
}

/** Returns the fake store's spies so a projection can be held to an operation count. */
export function installChats(records: AgentSessionRecord[]) {
  const byId = new Map(records.map((record) => [record.sessionId, record]))
  const store = {
    hostId: 'local',
    deletedChats: new DeletedChats(),
    getRecord: vi.fn((sessionId: string) => byId.get(sessionId) ?? null),
    getConversation: vi.fn((sessionId: string) => {
      const record = byId.get(sessionId)
      return record ? agentSessionConversationView(record) : null
    }),
    listConversations: vi.fn(() => records.map(agentSessionConversationView)),
    conversationsKeyedBy: vi.fn((keys: AgentSessionConversationKeys, key: string) =>
      records.map(agentSessionConversationView).filter((view) => keys(view).includes(key))
    )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ownership read touches only `deps.store.listConversations`, `conversationsKeyedBy`, `getRecord` and `hostId`; the rest of the host is never reached.
  setStructuredAgentSessionHost({ deps: { store } } as never)
  return store
}

/** One history row; the defaults are the owned Codex chat these tests share. */
export function historySession(overrides: Partial<AiVaultSession> = {}): AiVaultSession {
  return {
    id: `local:codex:${PROVIDER_SESSION}`,
    executionHostId: 'local',
    agent: 'codex',
    sessionId: PROVIDER_SESSION,
    title: 'Owned',
    cwd: '/repo',
    branch: null,
    model: null,
    filePath: `/sessions/rollout-${PROVIDER_SESSION}.jsonl`,
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-08-11T00:00:00.000Z',
    messageCount: 1,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: `codex resume '${PROVIDER_SESSION}'`,
    subagent: null,
    ...overrides
  }
}

export function listResult(): AiVaultListResult {
  return { sessions: [historySession()], issues: [], scannedAt: '2026-08-11T00:00:00.000Z' }
}
