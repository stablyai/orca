import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalTurnLifecycle } from '../../../../shared/agent-session/journal/agent-journal-turn-lifecycle'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import {
  ANTIGRAVITY_BOT_IDLE_COMPACTION_IDLE_MS,
  ANTIGRAVITY_BOT_IDLE_COMPACTION_MIN_TOKENS,
  idleCompactionDue,
  startStructuredAgentSessionIdleCompaction
} from './structured-agent-session-idle-compaction'

const BASE_TIME = 1_700_000_000_000
const ONE_HOUR_MS = 60 * 60_000

afterEach(() => {
  vi.useRealTimers()
})

describe('idleCompactionDue', () => {
  it('triggers for Antigravity Bot Home/Side chats at >=180k tokens after 10m idle', () => {
    expect(
      idleCompactionDue(
        {
          requestedAt: BASE_TIME,
          ttlMs: 0,
          contextTokens: ANTIGRAVITY_BOT_IDLE_COMPACTION_MIN_TOKENS
        },
        { provider: 'antigravity', isBotChat: true }
      )
    ).toEqual({
      dueAt: BASE_TIME + ANTIGRAVITY_BOT_IDLE_COMPACTION_IDLE_MS,
      expiresAt: null
    })
  })

  it('never triggers for Antigravity coding/supervised workers or non-bot chats', () => {
    expect(
      idleCompactionDue(
        { requestedAt: BASE_TIME, ttlMs: 0, contextTokens: 400_000 },
        { provider: 'antigravity', isBotChat: false }
      )
    ).toBeNull()
    expect(
      idleCompactionDue(
        { requestedAt: BASE_TIME, ttlMs: 0, contextTokens: 400_000 },
        { provider: 'antigravity' }
      )
    ).toBeNull()
  })

  it('does not trigger for Antigravity bot chats below 180k tokens', () => {
    expect(
      idleCompactionDue(
        {
          requestedAt: BASE_TIME,
          ttlMs: 0,
          contextTokens: ANTIGRAVITY_BOT_IDLE_COMPACTION_MIN_TOKENS - 1
        },
        { provider: 'antigravity', isBotChat: true }
      )
    ).toBeNull()
  })

  it('preserves Claude 1h cache compaction at >=200k tokens and 90% TTL', () => {
    expect(
      idleCompactionDue(
        { requestedAt: BASE_TIME, ttlMs: ONE_HOUR_MS, contextTokens: 200_000 },
        { provider: 'claude', isBotChat: false }
      )
    ).toEqual({
      dueAt: BASE_TIME + ONE_HOUR_MS * 0.9,
      expiresAt: BASE_TIME + ONE_HOUR_MS
    })
    expect(
      idleCompactionDue(
        { requestedAt: BASE_TIME, ttlMs: 5 * 60_000, contextTokens: 300_000 },
        { provider: 'claude', isBotChat: true }
      )
    ).toBeNull()
  })
})

function createRig({
  provider,
  isBotChat,
  turn
}: {
  provider: AgentSessionRecord['provider']
  isBotChat: boolean
  turn: AgentJournalTurnLifecycle
}) {
  let subscriber: Parameters<StructuredAgentSessionHost['subscribeTurnCompletions']>[0] | null =
    null
  let currentTurn = turn
  const conversationCommand = vi.fn(async () => ({
    ok: true as const,
    value: { command: 'compact' as const, state: 'completed' as const }
  }))
  const record = {
    sessionId: 'sess-1',
    provider,
    options: { model: 'gemini-4-neon' },
    providerHandleChain: [{ handle: { kind: 'native', nativeId: 'native-1' } }],
    location: { workspaceId: 'folder:bot-home', executionHostId: 'local' },
    lease: { runtimeFence: 1 }
  }
  const journal = {
    reads: {
      newestTurn: vi.fn(async () => currentTurn),
      pendingSubmissions: vi.fn(async () => []),
      statusIndicators: vi.fn(async () => ({}))
    },
    queuedMessages: {
      list: vi.fn(async () => [])
    },
    readWork: vi.fn(async () => ({ activeTurn: false, actionablePrompt: false }))
  }
  const warn = vi.fn()
  const context = {
    now: () => Date.now(),
    sessions: new Map([['sess-1', { child: {}, journal }]]),
    conversation: vi.fn(async () => ({ journal })),
    readChildWork: () => undefined,
    childWorkOpen: () => false,
    deps: {
      idleCompaction: {
        enabled: () => true,
        isBotChat: () => isBotChat
      },
      adapter: {
        promptCacheClock: () => null,
        holdsDispatch: () => false,
        awaitsSchedule: () => false,
        relayOpenWork: () => null
      },
      store: {
        getRecord: () => record,
        getConversation: () => ({ currentFence: 1 }),
        isSessionExplicitlyClosed: () => false
      },
      logger: { warn }
    }
  }
  const host = {
    subscribeTurnCompletions: (
      next: Parameters<StructuredAgentSessionHost['subscribeTurnCompletions']>[0]
    ) => {
      subscriber = next
      return () => {
        subscriber = null
      }
    },
    conversationCommand,
    releaseIdleSession: vi.fn(async () => {})
  }
  const controller = startStructuredAgentSessionIdleCompaction(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test harness for idle compaction scheduling
    () => context as unknown as StructuredAgentSessionMutationContext,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test harness for idle compaction host calls
    host as unknown as StructuredAgentSessionHost
  )
  return {
    controller,
    conversationCommand,
    warn,
    setTurn: (next: AgentJournalTurnLifecycle) => {
      currentTurn = next
    },
    emitCompletion: (turnId: string) =>
      subscriber?.emit({
        type: 'completion',
        completion: {
          sessionId: 'sess-1',
          turnId,
          scope: {
            workspaceId: 'folder:bot-home',
            workspaceKind: 'folder',
            executionHostId: 'local',
            wslDistro: null
          },
          outcome: 'success',
          completedAt: Date.now()
        }
      }),
    emitRunning: (running: boolean) => subscriber?.onObserved?.('sess-1', running)
  }
}

describe('startStructuredAgentSessionIdleCompaction (Antigravity)', () => {
  it('compacts an Antigravity Bot Home Chat at >=180k tokens only once idle >=10m', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const rig = createRig({
      provider: 'antigravity',
      isBotChat: true,
      turn: {
        turnId: 'turn-1',
        state: 'completed',
        outcome: 'success',
        completedAt: BASE_TIME,
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: BASE_TIME,
            usage: {
              inputTokens: 185_000,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 500
            }
          }
        }
      }
    })
    try {
      rig.emitCompletion('turn-1')
      // Idle < 10m must not trigger.
      await vi.advanceTimersByTimeAsync(ANTIGRAVITY_BOT_IDLE_COMPACTION_IDLE_MS - 1_000)
      expect(rig.conversationCommand).not.toHaveBeenCalled()

      // At 10m idle, gentle compaction fires.
      await vi.advanceTimersByTimeAsync(1_000)
      expect(rig.warn).not.toHaveBeenCalled()
      expect(rig.conversationCommand).toHaveBeenCalledTimes(1)
      expect(rig.conversationCommand).toHaveBeenCalledWith(
        { callerKey: 'trusted-local:idle-compaction' },
        expect.objectContaining({ command: 'compact', idle: true })
      )
    } finally {
      rig.controller.dispose()
    }
  })

  it('does not compact an Antigravity worker even at 400k tokens and 20m idle', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const rig = createRig({
      provider: 'antigravity',
      isBotChat: false,
      turn: {
        turnId: 'turn-1',
        state: 'completed',
        outcome: 'success',
        completedAt: BASE_TIME,
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: BASE_TIME,
            usage: {
              inputTokens: 400_000,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 1_000
            }
          }
        }
      }
    })
    try {
      rig.emitCompletion('turn-1')
      await vi.advanceTimersByTimeAsync(20 * 60_000)
      expect(rig.conversationCommand).not.toHaveBeenCalled()
    } finally {
      rig.controller.dispose()
    }
  })

  it('does not compact an Antigravity Bot Home Chat below 180k tokens or with unknown post-compaction usage', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const lowTokens = createRig({
      provider: 'antigravity',
      isBotChat: true,
      turn: {
        turnId: 'turn-low',
        state: 'completed',
        outcome: 'success',
        completedAt: BASE_TIME,
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: BASE_TIME,
            usage: {
              inputTokens: 179_999,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 500
            }
          }
        }
      }
    })
    try {
      lowTokens.emitCompletion('turn-low')
      await vi.advanceTimersByTimeAsync(20 * 60_000)
      expect(lowTokens.conversationCommand).not.toHaveBeenCalled()

      lowTokens.setTurn({
        turnId: 'turn-after-compact',
        state: 'completed',
        outcome: 'success',
        completedAt: Date.now(),
        contextUsage: { used: { kind: 'unknown', capturedAt: Date.now() } }
      })
      lowTokens.emitCompletion('turn-after-compact')
      await vi.advanceTimersByTimeAsync(20 * 60_000)
      expect(lowTokens.conversationCommand).not.toHaveBeenCalled()
    } finally {
      lowTokens.controller.dispose()
    }
  })

  it('cancels pending Antigravity Bot Home Chat compaction if activity resumes before 10m idle', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const interrupted = createRig({
      provider: 'antigravity',
      isBotChat: true,
      turn: {
        turnId: 'turn-high',
        state: 'completed',
        outcome: 'success',
        completedAt: BASE_TIME,
        contextUsage: {
          used: {
            kind: 'estimate',
            capturedAt: BASE_TIME,
            usage: {
              inputTokens: 250_000,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              outputTokens: 500
            }
          }
        }
      }
    })
    try {
      interrupted.emitCompletion('turn-high')
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      interrupted.emitRunning(true)
      await vi.advanceTimersByTimeAsync(15 * 60_000)
      expect(interrupted.conversationCommand).not.toHaveBeenCalled()
    } finally {
      interrupted.controller.dispose()
    }
  })
})
