import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  BotUsageLimitFallbackCoordinator,
  handleBotUsageLimitFallback
} from './bot-usage-limit-fallback'

const NOW = 1_000_000

function makeRecord(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  return {
    schemaVersion: 2,
    sessionId: 'orca_session_id:chat-1',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder:reviewer',
      workspaceKind: 'folder'
    },
    provider: 'claude',
    providerHandleChain: [],
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/claude' },
    lease: {
      sessionId: 'orca_session_id:chat-1',
      runtimeKind: 'native',
      runtimeFence: 2,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'k1',
      claimStatus: 'released',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

async function fallBackFrom(record: AgentSessionRecord) {
  let current = record
  const switchChatProvider = vi.fn(async (_id: string, target: { provider: string }) => {
    current = { ...current, provider: target.provider as AgentSessionRecord['provider'] }
    return { ok: true as const, record: current }
  })
  const send = vi.fn(async () => ({
    ok: true as const,
    replayed: false,
    fence: 3,
    cursor: { epoch: 'e1', sequence: 1 },
    value: {
      clientMessageId: 'm1',
      queued: { messageId: 'm1', position: 0, state: 'waiting' as const }
    }
  }))
  await handleBotUsageLimitFallback(
    {
      coordinator: new BotUsageLimitFallbackCoordinator(),
      botByHome: () => ({ id: 'bot-1', name: 'Reviewer', fallbackAgents: ['antigravity'] }),
      store: {
        hostId: 'local',
        getRecord: () => current,
        listVisibleSessionIds: () => [record.sessionId],
        isSessionTabVisible: () => true,
        listBackgroundSessionIds: () => [],
        isSessionInBackground: () => false,
        cancelUsageLimitContinue: vi.fn(),
        clearUsageLimitContinueCancel: vi.fn()
      },
      supportsAgent: () => true,
      switchChatProvider,
      send,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: note writer reads only store.getConversation and journal.appendItem.
      hostForNote: {
        deps: { store: { getRecord: () => current, getConversation: () => ({ currentFence: 2 }) } },
        conversation: async () => ({ journal: { appendItem: vi.fn() } })
      } as never,
      publish: vi.fn(),
      logger: { warn: vi.fn(), error: vi.fn() },
      now: () => NOW
    },
    {
      sessionId: record.sessionId,
      cut: { turnItemId: 'turn-1', resetsAt: NOW + 60_000, chain: 0 },
      blockedProviders: new Set(['claude'])
    }
  )
  return switchChatProvider
}

describe('usage-limit fallback permission mode', () => {
  it('keeps full-access when the fallback moves the chat to another provider', async () => {
    const switchChatProvider = await fallBackFrom(makeRecord({ permissionMode: 'full-access' }))
    expect(switchChatProvider).toHaveBeenCalledWith('orca_session_id:chat-1', {
      provider: 'antigravity',
      permissionMode: 'full-access'
    })
  })

  it.each(['ask', 'auto', 'accept-edits'])(
    'keeps the lower mode %s without escalating',
    async (mode) => {
      const switchChatProvider = await fallBackFrom(makeRecord({ permissionMode: mode }))
      expect(switchChatProvider.mock.calls[0]![1]).toMatchObject({ permissionMode: mode })
    }
  )

  it('names no permission mode when the chat has none recorded', async () => {
    const switchChatProvider = await fallBackFrom(makeRecord())
    expect(switchChatProvider.mock.calls[0]![1]).not.toHaveProperty('permissionMode')
  })
})
