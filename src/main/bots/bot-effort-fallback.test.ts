import { describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { getCompiledSchema } from '../schema-validation/zod-schema-compilation'
import { resolveBotSessionLaunchOverride } from './chats/bot-start-options'
import {
  BotUsageLimitFallbackCoordinator,
  handleBotUsageLimitFallback
} from './bot-usage-limit-fallback'

function makeBot(overrides: Record<string, unknown> = {}): Bot {
  return getCompiledSchema(BotSchema).parse({
    id: 'bot-1',
    name: 'Dev Expensive',
    hostId: 'local',
    folder: 'dev-expensive',
    folderWorkspaceId: 'folder:dev-expensive',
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
      workspaceId: 'folder:dev-expensive',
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

describe('resolveBotSessionLaunchOverride', () => {
  it('resolves per-chat launch overrides for orchestration send --chat new', () => {
    const bot = makeBot({
      agent: 'claude',
      launch: { model: 'claude-sonnet-5-5', options: { effort: 'high' } }
    })
    expect(resolveBotSessionLaunchOverride(bot, { effort: 'max' })).toEqual({
      model: 'claude-sonnet-5-5',
      options: { effort: 'max' }
    })
    expect(
      resolveBotSessionLaunchOverride(bot, { model: 'claude-opus-5-5', effort: 'medium' })
    ).toEqual({
      model: 'claude-opus-5-5',
      options: { effort: 'medium' }
    })
    expect(
      resolveBotSessionLaunchOverride(bot, {
        agent: 'antigravity',
        model: 'gemini-4-carbon',
        effort: 'medium'
      })
    ).toEqual({
      model: 'gemini-4-carbon',
      options: { effort: 'medium' }
    })
  })
})

describe('handleBotUsageLimitFallback with per-entry effort', () => {
  it('passes options: { effort } when switching to a fallback entry that specifies effort', async () => {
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
    const ok = await handleBotUsageLimitFallback(
      {
        coordinator: new BotUsageLimitFallbackCoordinator(),
        botByHome: () => ({
          id: 'bot-1',
          name: 'Dev Expensive',
          fallbackAgents: [{ agent: 'antigravity', model: 'gemini-4-carbon', effort: 'medium' }]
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
        switchChatProvider,
        send,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: note writer reads only store.getConversation and journal.appendItem.
        hostForNote: {
          deps: { store: hostStore },
          conversation: async () => ({ journal: { appendItem } })
        } as never,
        publish: vi.fn(),
        logger: { warn: vi.fn(), error: vi.fn() },
        now: () => 10_000
      },
      {
        sessionId: 'orca_session_id:chat-1',
        cut: { turnItemId: 'turn-1', resetsAt: 20_000, chain: 0 },
        blockedProviders: new Set()
      }
    )
    expect(ok).toBe(true)
    expect(switchChatProvider).toHaveBeenCalledWith('orca_session_id:chat-1', {
      provider: 'antigravity',
      model: 'gemini-4-carbon',
      options: { effort: 'medium' },
      keepPermissionMode: true
    })
  })
})
