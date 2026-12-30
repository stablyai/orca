import { describe, expect, it, vi } from 'vitest'
import { BotSchema } from '../../shared/bot-types'
import { applyBotUpdates } from '../../shared/rpc-contract/bots-params'
import { getCompiledSchema } from '../schema-validation/zod-schema-compilation'
import { formatBotChats } from '../../cli/bots/bot-chats-format'
import { formatBotFallbackEntry, parseBotFallbackSpec } from '../../shared/bots/bot-fallback'
import {
  isProviderSwitchAllowedForRecord,
  switchStructuredAgentSessionProvider
} from '../native-chat/agent-session-wire/operations/structured-agent-session-direct-switch'
import {
  BotUsageLimitFallbackCoordinator,
  formatFallbackResetTime,
  handleBotUsageLimitFallback
} from './bot-usage-limit-fallback'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'

function makeBot(overrides: Record<string, unknown> = {}) {
  return getCompiledSchema(BotSchema).parse({
    id: 'bot-1',
    name: 'Reviewer',
    hostId: 'local',
    folder: 'reviewer',
    folderWorkspaceId: 'folder:reviewer',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  })
}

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

describe('BotSchema and applyBotUpdates fallbackAgents', () => {
  it('round-trips legacy string and object entries, deduplicates, strips primary agent, and clears', () => {
    const legacyBot = makeBot({ fallbackAgents: ['claude', 'codex'] })
    expect(legacyBot.fallbackAgents).toEqual(['claude', 'codex'])

    const deduped = applyBotUpdates(legacyBot, {
      fallbackAgents: [
        'claude',
        { agent: 'antigravity', model: 'gemini-3-pro' },
        'codex',
        'antigravity'
      ]
    })
    expect(deduped.fallbackAgents).toEqual([
      { agent: 'antigravity', model: 'gemini-3-pro' },
      { agent: 'codex' }
    ])

    const switchedPrimary = applyBotUpdates(deduped, { agent: 'antigravity' })
    expect(switchedPrimary.fallbackAgents).toEqual([{ agent: 'codex' }])

    const cleared = applyBotUpdates(switchedPrimary, { fallbackAgents: null })
    expect(cleared.fallbackAgents).toBeUndefined()
  })

  it('drops malformed fallbackAgents instead of failing BotSchema parse', () => {
    const bot = makeBot({ fallbackAgents: ['not an agent!'] })
    expect(bot.fallbackAgents).toBeUndefined()
  })

  it('parses and formats CLI agent[:model] fallback specs', () => {
    expect(parseBotFallbackSpec('claude:claude-opus-5-5')).toEqual({
      agent: 'claude',
      model: 'claude-opus-5-5'
    })
    expect(parseBotFallbackSpec('omp:zai/glm-5.4')).toEqual({
      agent: 'omp',
      model: 'zai/glm-5.4'
    })
    expect(parseBotFallbackSpec('codex')).toEqual({ agent: 'codex' })
    expect(formatBotFallbackEntry({ agent: 'claude', model: 'claude-opus-5-5' })).toBe(
      'claude (claude-opus-5-5)'
    )
    expect(formatBotFallbackEntry('codex')).toBe('codex')
    expect(() => parseBotFallbackSpec('9unknown:m')).toThrow(/Invalid fallback agent/)
  })
})

describe('isProviderSwitchAllowedForRecord', () => {
  it('allows switching on bot homes while keeping non-bot sessions gated when release is off', () => {
    const deps = {
      isProviderSwitchReleased: () => false,
      isBotHome: (workspaceId: string) => workspaceId === 'folder:reviewer'
    }
    expect(isProviderSwitchAllowedForRecord(deps, makeRecord())).toBe(true)
    expect(
      isProviderSwitchAllowedForRecord(
        deps,
        makeRecord({
          location: {
            executionHostId: 'local',
            wslDistro: null,
            workspaceId: 'worktree:other',
            workspaceKind: 'git-worktree'
          }
        })
      )
    ).toBe(false)
  })
})

describe('formatBotChats runtime metadata', () => {
  it('prints agent, model, and account on each chat line', () => {
    const output = formatBotChats(
      {
        bot: 'Reviewer',
        chats: [
          {
            id: 'orca_session_id:1',
            title: 'PR #42',
            lastActivityAt: 10_000,
            lastAsked: 'Review',
            lastSaid: 'LGTM',
            agent: 'claude',
            model: 'claude-sonnet-4-5',
            account: 'work',
            home: false,
            self: false,
            closed: false
          }
        ]
      },
      undefined,
      10_000
    )
    expect(output).toContain('[claude · claude-sonnet-4-5 · work]')
  })
})

describe('BotUsageLimitFallbackCoordinator and handleBotUsageLimitFallback', () => {
  it('picks the next non-limited supported agent in fallbackAgents order and switches with continue', async () => {
    const now = 1_000_000
    const coordinator = new BotUsageLimitFallbackCoordinator()
    let record = makeRecord({ provider: 'claude' })
    const switchChatProvider = vi.fn(async (_id: string, target: { provider: string }) => {
      record = {
        ...record,
        provider: target.provider,
        lease: { ...record.lease, runtimeFence: record.lease.runtimeFence + 1 }
      }
      return { ok: true as const, record }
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
    const appendItem = vi.fn(async (_kind: unknown, _body: { text: string }) => undefined)
    const hostStore = {
      getRecord: () => record,
      getConversation: () => ({ currentFence: record.lease.runtimeFence })
    }

    const handled = await handleBotUsageLimitFallback(
      {
        coordinator,
        botByHome: () => ({
          id: 'bot-1',
          name: 'Reviewer',
          fallbackAgents: ['claude', 'antigravity', { agent: 'codex', model: 'gpt-5.4' }]
        }),
        store: {
          hostId: 'local',
          getRecord: () => record,
          listVisibleSessionIds: () => [record.sessionId],
          isSessionTabVisible: () => true,
          listBackgroundSessionIds: () => [],
          isSessionInBackground: () => false,
          cancelUsageLimitContinue: vi.fn(),
          clearUsageLimitContinueCancel: vi.fn()
        },
        supportsAgent: (_r, agent) => agent !== 'antigravity',
        switchChatProvider,
        send,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: note writer reads only store.getConversation and journal.appendItem.
        hostForNote: {
          deps: { store: hostStore },
          conversation: async () => ({ journal: { appendItem } })
        } as never,
        publish: vi.fn(),
        logger: { warn: vi.fn(), error: vi.fn() },
        now: () => now
      },
      {
        sessionId: record.sessionId,
        cut: { turnItemId: 'turn-1', resetsAt: now + 60_000, chain: 0 },
        blockedProviders: new Set(['claude'])
      }
    )

    expect(handled).toBe(true)
    expect(switchChatProvider).toHaveBeenCalledWith(record.sessionId, {
      provider: 'codex',
      model: 'gpt-5.4',
      keepPermissionMode: true
    })
    expect(send).toHaveBeenCalledTimes(1)
    expect(appendItem).not.toHaveBeenCalled()
  })

  it('ignores a cut observed before a manual switch moved the chat to another provider', async () => {
    const now = 1_000_000
    const record = makeRecord({ provider: 'grok', providerSwitchedAtFence: 5 })
    const switchChatProvider = vi.fn()
    const handled = await handleBotUsageLimitFallback(
      {
        coordinator: new BotUsageLimitFallbackCoordinator(),
        botByHome: () => ({ id: 'bot-1', name: 'Reviewer', fallbackAgents: ['claude', 'codex'] }),
        store: {
          hostId: 'local',
          getRecord: () => record,
          listVisibleSessionIds: () => [record.sessionId],
          isSessionTabVisible: () => true,
          listBackgroundSessionIds: () => [],
          isSessionInBackground: () => false,
          cancelUsageLimitContinue: vi.fn(),
          clearUsageLimitContinueCancel: vi.fn()
        },
        supportsAgent: () => true,
        switchChatProvider,
        send: vi.fn(),
        hostForNote: {} as never,
        publish: vi.fn(),
        logger: { warn: vi.fn(), error: vi.fn() },
        now: () => now
      },
      {
        sessionId: record.sessionId,
        cut: { turnItemId: 'turn-1', resetsAt: now + 60_000, chain: 0, fence: 3 },
        blockedProviders: new Set(['claude'])
      }
    )

    expect(handled).toBe(false)
    expect(switchChatProvider).not.toHaveBeenCalled()
  })

  it('opens unloaded conversations outside serialize so bots.chat.setAgent does not deadlock', async () => {
    const inLane = new Set<string>()
    const serialize = async <T>(id: string, fn: () => Promise<T>): Promise<T> => {
      if (inLane.has(id)) {
        throw new Error(`Deadlock: re-entered serialize for ${id}`)
      }
      inLane.add(id)
      try {
        return await fn()
      } finally {
        inLane.delete(id)
      }
    }
    const ctx = {
      sessions: new Map(),
      serialize,
      conversation: async (id: string) => serialize(id, async () => null),
      publishStatus: vi.fn()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: returns not_found right after conversation() settles when session is absent.
    const outcome = await switchStructuredAgentSessionProvider(ctx as never, 'missing-session', {
      provider: 'claude'
    })
    expect(outcome).toEqual({
      ok: false,
      code: 'not_found',
      message: 'Chat session not found.'
    })
  })

  it('notifies once with the earliest reset time when every fallback agent is exhausted', async () => {
    const now = 1_000_000
    const earliest = now + 120_000
    const later = now + 600_000
    const coordinator = new BotUsageLimitFallbackCoordinator()
    coordinator.recordExhausted('orca_session_id:chat-1', 'codex', later, now)
    const record = makeRecord({ provider: 'claude' })
    const appendItem = vi.fn(async (_kind: unknown, _body: { text: string }) => undefined)
    const hostStore = {
      getRecord: () => record,
      getConversation: () => ({ currentFence: record.lease.runtimeFence })
    }
    const deps = {
      coordinator,
      botByHome: () => ({
        id: 'bot-1',
        name: 'Reviewer',
        fallbackAgents: ['claude' as const, 'codex' as const]
      }),
      store: {
        hostId: 'local',
        getRecord: () => record,
        listVisibleSessionIds: () => [record.sessionId],
        isSessionTabVisible: () => true,
        listBackgroundSessionIds: () => [],
        isSessionInBackground: () => false,
        cancelUsageLimitContinue: vi.fn(),
        clearUsageLimitContinueCancel: vi.fn()
      },
      supportsAgent: () => true,
      switchChatProvider: vi.fn(),
      send: vi.fn(),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: note writer reads only store.getConversation and journal.appendItem.
      hostForNote: {
        deps: { store: hostStore },
        conversation: async () => ({ journal: { appendItem } })
      } as never,
      publish: vi.fn(),
      logger: { warn: vi.fn(), error: vi.fn() },
      now: () => now
    }

    const input = {
      sessionId: record.sessionId,
      cut: { turnItemId: 'turn-2', resetsAt: earliest, chain: 0 },
      blockedProviders: new Set(['claude', 'codex'])
    }
    expect(await handleBotUsageLimitFallback(deps, input)).toBe(false)
    expect(await handleBotUsageLimitFallback(deps, input)).toBe(false)

    expect(appendItem).toHaveBeenCalledTimes(1)
    const noteBody = appendItem.mock.calls[0]?.[1]
    expect(noteBody?.text).toContain(formatFallbackResetTime(earliest))
    expect(noteBody?.text).not.toContain(formatFallbackResetTime(later))
  })
})
