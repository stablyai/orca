import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionContextUsage } from '../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import {
  contextUsageUsedTokens,
  startStructuredAgentSessionIdleCompaction
} from './structured-agent-session-idle-compaction'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'

type TurnCompletionListener = Parameters<StructuredAgentSessionHost['subscribeTurnCompletions']>[0]

function createHarness(options: {
  provider: string
  compactCapability?: boolean
  thresholdTokens?: (provider: string) => number | null
  idleEnabled?: boolean
  contextUsage: AgentSessionContextUsage
  turnId?: string
  queuedCount?: number
  pendingCount?: number
  childWorkOpen?: () => boolean
  promptCacheClock?: { requestedAt: number; ttlMs: number; contextTokens: number } | null
}) {
  let listener: TurnCompletionListener | null = null
  const conversationCommand = vi.fn(async () => ({
    ok: true as const,
    value: { command: 'compact' as const, state: 'completed' as const }
  }))
  const record = {
    sessionId: 'session-1',
    provider: options.provider,
    options: {},
    location: { workspaceId: 'ws-1', executionHostId: 'local' },
    providerHandleChain: [],
    providerContextBoundary: undefined,
    launchedAccount: undefined,
    runtimeFence: 1
  }
  const turn = {
    turnId: options.turnId ?? 'turn-1',
    state: 'completed' as const,
    contextUsage: options.contextUsage
  }
  const journal = {
    readWork: async () => ({ activeTurn: false, actionablePrompt: false }),
    reads: {
      newestTurn: async () => turn,
      pendingSubmissions: async () => Array.from({ length: options.pendingCount ?? 0 }, () => ({})),
      optionsContext: async () => ({ contextUsage: options.contextUsage })
    },
    queuedMessages: {
      list: async () => Array.from({ length: options.queuedCount ?? 0 }, () => ({}))
    }
  }
  const now = () => Date.now()
  const warn = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double supplying only the context fields read by startStructuredAgentSessionIdleCompaction.
  const context = {
    now,
    sessions: new Map([['session-1', { child: {}, journal }]]),
    conversation: async () => ({ journal }),
    readChildWork: () => [],
    childWorkOpen: () => options.childWorkOpen?.() ?? false,
    deps: {
      store: {
        getRecord: () => record,
        getConversation: () => ({ record }),
        isSessionExplicitlyClosed: () => false,
        latestRuntimeFence: () => 1
      },
      agents: {
        capabilities: () => ({ compact: options.compactCapability ?? true })
      },
      adapter: {
        promptCacheClock: () => options.promptCacheClock ?? null
      },
      idleCompaction: {
        enabled: () => options.idleEnabled ?? false,
        thresholdTokens: options.thresholdTokens,
        thresholdDelayMs: 50
      },
      logger: {
        warn
      }
    }
  } as unknown as StructuredAgentSessionMutationContext

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double supplying only the host methods called by startStructuredAgentSessionIdleCompaction.
  const host = {
    subscribeTurnCompletions: (next: TurnCompletionListener) => {
      listener = next
      return () => {
        listener = null
      }
    },
    conversationCommand,
    releaseIdleSession: vi.fn(async () => {})
  } as unknown as StructuredAgentSessionHost

  const handle = startStructuredAgentSessionIdleCompaction(() => context, host)
  return {
    handle,
    conversationCommand,
    warn,
    emitCompletion: (turnId = options.turnId ?? 'turn-1') =>
      listener?.emit({
        type: 'completion',
        completion: {
          scope: {
            workspaceId: 'ws-1',
            executionHostId: 'local',
            wslDistro: null,
            workspaceKind: 'git-worktree'
          },
          sessionId: 'session-1',
          turnId,
          outcome: 'success',
          completedAt: now()
        }
      }),
    observeRunning: (running: boolean) => listener?.onObserved?.('session-1', running)
  }
}

describe('contextUsageUsedTokens', () => {
  it('extracts tokens from estimate, report, and percentage+window usage', () => {
    expect(
      contextUsageUsedTokens({
        used: {
          kind: 'estimate',
          capturedAt: 1,
          usage: {
            inputTokens: 120_000,
            cacheCreationInputTokens: 20_000,
            cacheReadInputTokens: 15_000,
            outputTokens: 4_000
          }
        }
      })
    ).toBe(155_000)

    expect(
      contextUsageUsedTokens({
        used: {
          kind: 'report',
          model: 'claude',
          usedTokens: 182_000,
          windowTokens: 200_000,
          percentage: 91,
          categories: [],
          capturedAt: 1
        }
      })
    ).toBe(182_000)

    expect(
      contextUsageUsedTokens({
        window: { tokens: 1_000_000, capturedAt: 1 },
        used: { kind: 'percentage', percentage: 18, capturedAt: 1 }
      })
    ).toBe(180_000)

    expect(contextUsageUsedTokens({ used: { kind: 'unknown', capturedAt: 1 } })).toBeNull()
  })
})

describe('threshold auto-compaction invariants', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('auto-compacts Antigravity when a completed turn reaches the configured threshold', async () => {
    vi.useFakeTimers()
    const harness = createHarness({
      provider: 'antigravity',
      thresholdTokens: (provider) => (provider === 'antigravity' ? 150_000 : null),
      contextUsage: {
        window: { tokens: 1_000_000, capturedAt: 1 },
        used: {
          kind: 'estimate',
          capturedAt: 1,
          usage: {
            inputTokens: 160_000,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 1_000
          }
        }
      }
    })

    harness.emitCompletion('turn-1')
    await vi.advanceTimersByTimeAsync(60)

    expect(harness.warn).not.toHaveBeenCalled()
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    expect(harness.conversationCommand).toHaveBeenCalledWith(
      { callerKey: 'trusted-local:idle-compaction' },
      expect.objectContaining({ command: 'compact', idle: true })
    )
    harness.handle.dispose()
  })

  it('never triggers on a compact command turn completion or below threshold', async () => {
    vi.useFakeTimers()
    const harness = createHarness({
      provider: 'antigravity',
      thresholdTokens: () => 150_000,
      turnId: 'compact:cmd-1',
      contextUsage: {
        used: {
          kind: 'estimate',
          capturedAt: 1,
          usage: {
            inputTokens: 250_000,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 0
          }
        }
      }
    })

    harness.emitCompletion('compact:cmd-1')
    await vi.advanceTimersByTimeAsync(100)
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    harness.handle.dispose()

    const below = createHarness({
      provider: 'codex',
      thresholdTokens: () => 180_000,
      contextUsage: {
        used: {
          kind: 'estimate',
          capturedAt: 1,
          usage: {
            inputTokens: 140_000,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 0
          }
        }
      }
    })
    below.emitCompletion('turn-1')
    await vi.advanceTimersByTimeAsync(100)
    expect(below.conversationCommand).not.toHaveBeenCalled()
    below.handle.dispose()
  })

  it('skips providers without compact capability and cancels when a new turn starts', async () => {
    vi.useFakeTimers()
    const unsupported = createHarness({
      provider: 'gemini',
      compactCapability: false,
      thresholdTokens: () => 100_000,
      contextUsage: {
        used: {
          kind: 'estimate',
          capturedAt: 1,
          usage: {
            inputTokens: 200_000,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 0
          }
        }
      }
    })
    unsupported.emitCompletion('turn-1')
    await vi.advanceTimersByTimeAsync(100)
    expect(unsupported.conversationCommand).not.toHaveBeenCalled()
    unsupported.handle.dispose()

    const cancelled = createHarness({
      provider: 'antigravity',
      thresholdTokens: () => 150_000,
      contextUsage: {
        used: {
          kind: 'estimate',
          capturedAt: 1,
          usage: {
            inputTokens: 180_000,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 0
          }
        }
      }
    })
    cancelled.emitCompletion('turn-1')
    cancelled.observeRunning(true)
    await vi.advanceTimersByTimeAsync(100)
    expect(cancelled.conversationCommand).not.toHaveBeenCalled()
    cancelled.handle.dispose()
  })

  it('preserves idle cache compaction when temporary open work blocks the threshold check', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_760_000_000_000)
    let openWork = true
    const harness = createHarness({
      provider: 'claude',
      idleEnabled: true,
      thresholdTokens: () => 300_000,
      childWorkOpen: () => openWork,
      promptCacheClock: {
        requestedAt: Date.now(),
        ttlMs: 60 * 60_000,
        contextTokens: 210_000
      },
      contextUsage: {
        used: {
          kind: 'estimate',
          capturedAt: 1,
          usage: {
            inputTokens: 210_000,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 0
          }
        }
      }
    })

    harness.emitCompletion('turn-1')
    await vi.advanceTimersByTimeAsync(100)
    expect(harness.conversationCommand).not.toHaveBeenCalled()

    openWork = false
    await vi.advanceTimersByTimeAsync(54 * 60_000)
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
  })
})
