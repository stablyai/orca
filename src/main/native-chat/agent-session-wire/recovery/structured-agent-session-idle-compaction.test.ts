import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import {
  nativeChatAutoCompactPolicy,
  nativeChatAutoCompactReading,
  updateNativeChatAutoCompactPolicy
} from '#shared/native-chat/settings/native-chat-auto-compact'
import {
  contextUsageUsedTokens,
  startStructuredAgentSessionIdleCompaction
} from './structured-agent-session-idle-compaction'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'

type TurnCompletionListener = Parameters<StructuredAgentSessionHost['subscribeTurnCompletions']>[0]

const estimate = (tokens: number, windowTokens?: number, capturedAt = Date.now()) => ({
  ...(windowTokens ? { window: { tokens: windowTokens, capturedAt } } : {}),
  used: {
    kind: 'estimate' as const,
    capturedAt,
    usage: {
      inputTokens: tokens,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      outputTokens: 0
    }
  }
})

const claudeReport = (usedTokens: number, windowTokens: number, autoCompactAtTokens?: number) => ({
  used: {
    kind: 'report' as const,
    model: 'claude',
    usedTokens,
    windowTokens,
    percentage: Math.round((usedTokens / windowTokens) * 100),
    ...(autoCompactAtTokens ? { autoCompactAtTokens } : {}),
    categories: [],
    capturedAt: Date.now()
  }
})

function createHarness(options: {
  provider: string
  settings?: { nativeChatAutoCompactThresholds?: unknown }
  idleEnabled?: boolean
  contextUsage?: AgentSessionContextUsage
  queuedCount?: number
  pendingCount?: number
  childWorkOpen?: () => boolean
  promptCacheClock?: { requestedAt: number; ttlMs: number; contextTokens: number } | null
}) {
  const sessionId = 'session-1'
  let listener: TurnCompletionListener | null = null
  const settings = { current: options.settings ?? {} }
  const conversationCommand = vi.fn(async () => ({
    ok: true as const,
    value: { command: 'compact' as const, state: 'completed' as const }
  }))
  const record: { providerContextBoundary?: { operationId: string } } & Record<string, unknown> = {
    sessionId,
    provider: options.provider,
    options: {},
    location: { workspaceId: 'ws-1', executionHostId: 'local' },
    providerHandleChain: [],
    launchedAccount: undefined,
    runtimeFence: 1
  }
  let usage: AgentSessionContextUsage = options.contextUsage ?? {}
  let turn = { turnId: 'turn-1', state: 'completed' as const, contextUsage: usage }
  const appendItem = vi.fn(async () => {})
  const journal = {
    appendItem,
    readWork: async () => ({ activeTurn: false, actionablePrompt: false }),
    reads: {
      newestTurn: async () => turn,
      pendingSubmissions: async () => Array.from({ length: options.pendingCount ?? 0 }, () => ({})),
      optionsContext: async () => ({ contextUsage: usage })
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
    sessions: new Map([[sessionId, { child: {}, journal }]]),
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
        capabilities: () => ({ compact: true })
      },
      adapter: {
        promptCacheClock: () => options.promptCacheClock ?? null
      },
      idleCompaction: {
        enabled: () => options.idleEnabled ?? false,
        policy: (provider: string) => nativeChatAutoCompactPolicy(settings.current, provider),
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

  const emit = (
    turnId: string,
    extra: { outcome?: 'success' | 'failure'; awaitingUser?: true } = {}
  ) =>
    listener?.emit({
      type: 'completion',
      completion: {
        scope: {
          workspaceId: 'ws-1',
          executionHostId: 'local',
          wslDistro: null,
          workspaceKind: 'git-worktree'
        },
        sessionId,
        turnId,
        outcome: extra.outcome ?? 'success',
        ...(extra.awaitingUser ? { awaitingUser: true as const } : {}),
        completedAt: now()
      }
    })

  const handle = startStructuredAgentSessionIdleCompaction(() => context, host)
  let turns = 0
  return {
    handle,
    conversationCommand,
    appendItem,
    warn,
    settings,
    record,
    /** A normal turn finishing with `next` as the chat's context usage. */
    turn: async (
      next: AgentSessionContextUsage,
      extra?: { outcome?: 'success' | 'failure'; awaitingUser?: true }
    ) => {
      turns += 1
      usage = next
      turn = { turnId: `turn-${turns}`, state: 'completed', contextUsage: next }
      emit(turn.turnId, extra)
      await vi.advanceTimersByTimeAsync(60)
    },
    /** Our own `/compact` command turn finishing. */
    compacted: async (
      next: AgentSessionContextUsage = { used: { kind: 'unknown', capturedAt: Date.now() } }
    ) => {
      usage = next
      emit(`compact:cmd-${turns}`)
      await vi.advanceTimersByTimeAsync(60)
    },
    /** The person sending `/compact` themselves. */
    manualCompact: async () => {
      handle.commandRequested({ envelope: { sessionId }, command: 'compact' })
      usage = { used: { kind: 'unknown', capturedAt: Date.now() } }
      emit(`compact:manual-${turns}`)
      await vi.advanceTimersByTimeAsync(60)
    },
    observeRunning: (running: boolean) => listener?.onObserved?.(sessionId, running)
  }
}

describe('auto-compact policy and readings', () => {
  it('defaults on, reads legacy numbers as a cap, and keeps explicit off', () => {
    expect(nativeChatAutoCompactPolicy({}, 'claude')).toEqual({
      percent: 50,
      maxTokens: 200_000,
      source: 'default'
    })
    expect(
      nativeChatAutoCompactPolicy({ nativeChatAutoCompactThresholds: { codex: 150_000 } }, 'codex')
    ).toEqual({ percent: null, maxTokens: 150_000, source: 'custom' })
    expect(
      nativeChatAutoCompactPolicy({ nativeChatAutoCompactThresholds: { codex: 0 } }, 'codex')
    ).toBeNull()
    const off = updateNativeChatAutoCompactPolicy({}, 'claude', { percent: null, maxTokens: null })
    expect(off).toEqual({ claude: { off: true } })
    expect(
      nativeChatAutoCompactPolicy({ nativeChatAutoCompactThresholds: off }, 'claude')
    ).toBeNull()
    expect(
      nativeChatAutoCompactPolicy({ nativeChatAutoCompactThresholds: { pi: 'junk' } }, 'pi')
    ).toBeNull()
  })

  it('takes whichever of percent and cap comes first, and never guesses a window', () => {
    const both = { percent: 50, maxTokens: 200_000 }
    expect(nativeChatAutoCompactReading(both, estimate(1, 200_000))?.threshold).toBe(100_000)
    expect(nativeChatAutoCompactReading(both, estimate(1, 1_000_000))?.threshold).toBe(200_000)
    expect(nativeChatAutoCompactReading(both, claudeReport(1, 200_000))?.threshold).toBe(100_000)
    const percentOnly = { percent: 40, maxTokens: null }
    expect(nativeChatAutoCompactReading(percentOnly, estimate(1, 500_000))?.threshold).toBe(200_000)
    expect(nativeChatAutoCompactReading(percentOnly, estimate(1))).toBeNull()
    expect(nativeChatAutoCompactReading(both, estimate(150_000))).toMatchObject({
      used: 150_000,
      threshold: 200_000,
      unit: 'tokens'
    })
    expect(
      nativeChatAutoCompactReading(both, {
        used: { kind: 'percentage', percentage: 63, capturedAt: 1 }
      })
    ).toMatchObject({ used: 63, threshold: 50, unit: 'percent' })
    expect(
      nativeChatAutoCompactReading(both, { used: { kind: 'unknown', capturedAt: 1 } })
    ).toBeNull()
    expect(nativeChatAutoCompactReading(both, {})).toBeNull()
  })

  it('extracts tokens from estimate, report, and percentage+window usage', () => {
    expect(contextUsageUsedTokens(estimate(155_000))).toBe(155_000)
    expect(contextUsageUsedTokens(claudeReport(182_000, 200_000))).toBe(182_000)
    expect(
      contextUsageUsedTokens({
        window: { tokens: 1_000_000, capturedAt: 1 },
        used: { kind: 'percentage', percentage: 18, capturedAt: 1 }
      })
    ).toBe(180_000)
    expect(contextUsageUsedTokens({ used: { kind: 'unknown', capturedAt: 1 } })).toBeNull()
  })
})

describe('threshold auto-compaction', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is on by default at 50% of the window or 200k, whichever is first', async () => {
    vi.useFakeTimers()
    const small = createHarness({ provider: 'codex' })
    await small.turn(estimate(99_000, 200_000))
    expect(small.conversationCommand).not.toHaveBeenCalled()
    await small.turn(estimate(101_000, 200_000))
    expect(small.conversationCommand).toHaveBeenCalledTimes(1)
    expect(small.conversationCommand).toHaveBeenCalledWith(
      { callerKey: 'trusted-local:idle-compaction' },
      expect.objectContaining({ command: 'compact', idle: true })
    )
    small.handle.dispose()

    const large = createHarness({ provider: 'codex' })
    await large.turn(estimate(190_000, 1_000_000))
    expect(large.conversationCommand).not.toHaveBeenCalled()
    await large.turn(estimate(201_000, 1_000_000))
    expect(large.conversationCommand).toHaveBeenCalledTimes(1)
    large.handle.dispose()
  })

  it('uses a reported percentage directly and does nothing without any numbers', async () => {
    vi.useFakeTimers()
    const kiro = createHarness({ provider: 'kiro' })
    await kiro.turn({ used: { kind: 'percentage', percentage: 49, capturedAt: Date.now() } })
    expect(kiro.conversationCommand).not.toHaveBeenCalled()
    await kiro.turn({ used: { kind: 'percentage', percentage: 51, capturedAt: Date.now() } })
    expect(kiro.conversationCommand).toHaveBeenCalledTimes(1)
    kiro.handle.dispose()

    const percentOnly = createHarness({
      provider: 'pi',
      settings: { nativeChatAutoCompactThresholds: { pi: { percent: 30, maxTokens: null } } }
    })
    await percentOnly.turn(estimate(900_000))
    await percentOnly.turn({})
    expect(percentOnly.conversationCommand).not.toHaveBeenCalled()
    percentOnly.handle.dispose()
  })

  it('honours a legacy token cap and an explicit off', async () => {
    vi.useFakeTimers()
    const legacy = createHarness({
      provider: 'claude',
      settings: { nativeChatAutoCompactThresholds: { claude: 300_000 } }
    })
    await legacy.turn(claudeReport(250_000, 1_000_000, 900_000))
    expect(legacy.conversationCommand).not.toHaveBeenCalled()
    await legacy.turn(claudeReport(310_000, 1_000_000, 900_000))
    expect(legacy.conversationCommand).toHaveBeenCalledTimes(1)
    legacy.handle.dispose()

    const off = createHarness({
      provider: 'claude',
      settings: { nativeChatAutoCompactThresholds: { claude: { off: true } } }
    })
    await off.turn(claudeReport(900_000, 1_000_000, 950_000))
    expect(off.conversationCommand).not.toHaveBeenCalled()
    off.handle.dispose()
  })

  it('leaves Claude alone by default when its own auto-compact is turned off', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ provider: 'claude' })
    await harness.turn(claudeReport(150_000, 200_000))
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    harness.settings.current = {
      nativeChatAutoCompactThresholds: { claude: { percent: 50, maxTokens: null } }
    }
    await harness.turn(claudeReport(150_000, 200_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
  })

  it('waits for a successful, settled turn with nothing queued or pending', async () => {
    vi.useFakeTimers()
    for (const blocked of [{ queuedCount: 1 }, { pendingCount: 1 }]) {
      const harness = createHarness({ provider: 'codex', ...blocked })
      await harness.turn(estimate(300_000, 400_000))
      expect(harness.conversationCommand).not.toHaveBeenCalled()
      harness.handle.dispose()
    }
    const harness = createHarness({ provider: 'codex' })
    await harness.turn(estimate(300_000, 400_000), { awaitingUser: true })
    await harness.turn(estimate(300_000, 400_000), { outcome: 'failure' })
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    harness.handle.dispose()

    const cancelled = createHarness({ provider: 'codex' })
    void cancelled.turn(estimate(300_000, 400_000))
    cancelled.observeRunning(true)
    await vi.advanceTimersByTimeAsync(100)
    expect(cancelled.conversationCommand).not.toHaveBeenCalled()
    cancelled.handle.dispose()
  })
})

describe('auto-compaction loop guard', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // System prompt plus tool definitions already exceed the threshold: compacting can't help.
  const overheadHarness = () =>
    createHarness({
      provider: 'codex',
      settings: { nativeChatAutoCompactThresholds: { codex: 50_000 } }
    })

  it('pauses once compacting cannot get under a threshold below the fixed overhead', async () => {
    vi.useFakeTimers()
    const harness = overheadHarness()
    await harness.turn(estimate(70_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    await harness.compacted()
    await harness.turn(estimate(62_000))
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    await harness.turn(estimate(66_000))
    await harness.turn(estimate(68_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    expect(harness.appendItem).toHaveBeenCalledTimes(1)
    expect(harness.appendItem).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'orca' }),
      expect.objectContaining({ kind: 'status', tone: 'notice', presentation: 'turn-notice' }),
      expect.anything()
    )
    harness.handle.dispose()
  })

  it('pauses when a compaction barely shrinks the context', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ provider: 'codex' })
    await harness.turn(estimate(110_000, 200_000))
    await harness.compacted()
    await harness.turn(estimate(95_000, 200_000))
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    await harness.turn(estimate(120_000, 200_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    expect(harness.appendItem).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
  })

  it('resumes after a manual compact, a settings change, or a cleared chat', async () => {
    vi.useFakeTimers()
    const harness = overheadHarness()
    await harness.turn(estimate(70_000))
    await harness.compacted()
    await harness.turn(estimate(62_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)

    await harness.manualCompact()
    await harness.turn(estimate(64_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(2)
    await harness.compacted()
    await harness.turn(estimate(62_000))

    harness.settings.current = { nativeChatAutoCompactThresholds: { codex: 55_000 } }
    await harness.turn(estimate(64_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(3)
    await harness.compacted()
    await harness.turn(estimate(62_000))

    harness.record.providerContextBoundary = { operationId: 'cleared' }
    await harness.turn(estimate(64_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(4)
    harness.handle.dispose()
  })

  it('resumes once context drops below where the pause left it', async () => {
    vi.useFakeTimers()
    const harness = overheadHarness()
    await harness.turn(estimate(70_000))
    await harness.compacted()
    await harness.turn(estimate(62_000))
    await harness.turn(estimate(30_000))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await harness.turn(estimate(80_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(2)
    harness.handle.dispose()
  })

  it('waits out the cooldown and caps compactions that are never measured', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ provider: 'codex' })
    await harness.turn(estimate(120_000, 200_000))
    await harness.compacted()
    await harness.turn(estimate(40_000, 200_000))
    await harness.turn(estimate(130_000, 200_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await harness.turn(estimate(130_000, 200_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(2)

    // The provider keeps restating an old reading, so no compaction is ever confirmed.
    const stale = estimate(150_000, 200_000)
    const unmeasured = createHarness({ provider: 'codex' })
    for (let round = 0; round < 6; round += 1) {
      await unmeasured.turn(stale)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
    }
    expect(unmeasured.conversationCommand).toHaveBeenCalledTimes(3)
    expect(unmeasured.appendItem).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
    unmeasured.handle.dispose()
  })

  it('keeps idle-cache compaction off a paused chat', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_760_000_000_000)
    const harness = createHarness({
      provider: 'claude',
      idleEnabled: true,
      settings: { nativeChatAutoCompactThresholds: { claude: 50_000 } },
      promptCacheClock: { requestedAt: Date.now(), ttlMs: 60 * 60_000, contextTokens: 210_000 }
    })
    await harness.turn(claudeReport(230_000, 1_000_000, 900_000))
    await harness.compacted()
    await harness.turn(claudeReport(220_000, 1_000_000, 900_000))
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
  })

  it('still runs idle-cache compaction when open work blocks the threshold check', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_760_000_000_000)
    let openWork = true
    const harness = createHarness({
      provider: 'claude',
      idleEnabled: true,
      settings: { nativeChatAutoCompactThresholds: { claude: 300_000 } },
      childWorkOpen: () => openWork,
      promptCacheClock: { requestedAt: Date.now(), ttlMs: 60 * 60_000, contextTokens: 210_000 }
    })
    await harness.turn(estimate(210_000))
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    openWork = false
    await vi.advanceTimersByTimeAsync(54 * 60_000)
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
  })
})
