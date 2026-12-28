import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import {
  contextUsageUsedTokens,
  nativeChatAutoCompactPolicy,
  nativeChatAutoCompactReading,
  updateNativeChatAutoCompactPolicy
} from '#shared/native-chat/settings/native-chat-auto-compact'
import { startStructuredAgentSessionIdleCompaction } from './structured-agent-session-idle-compaction'
import { createAutoCompactGuard } from './structured-agent-session-auto-compact-guard'
import { readCodexContextUsage } from '../../../codex/structured/journal/codex-context-usage'
import { PiRpcContextUsage } from '../../../pi/rpc/rpc-context-usage'
import { grokBilledUsed } from '../../../acp/acp-dialects/grok-context-usage'
import { acpWindowUsage } from '../../../acp/timeline/acp-context-usage'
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

// Real adapter output: Codex's token-usage frame and Pi's get_session_stats answer.
const codexReading = (usedTokens: number, windowTokens: number) =>
  readCodexContextUsage(
    { tokenUsage: { last: { totalTokens: usedTokens }, modelContextWindow: windowTokens } },
    Date.now()
  )!
const piReading = (usedTokens: number, windowTokens: number): AgentSessionContextUsage => {
  const [event] = new PiRpcContextUsage().stats(
    { contextUsage: { tokens: usedTokens, contextWindow: windowTokens, percent: null } },
    Date.now()
  )
  return event?.type === 'context.usage' ? event.usage : {}
}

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
  const refused = {
    ok: false as const,
    refusal: { code: 'structured_agent_session_unsupported' as const, message: 'The chat is busy.' }
  }
  const started = {
    ok: true as const,
    replayed: false,
    fence: 1,
    cursor: { epoch: 'e', sequence: 1 },
    value: { command: 'compact' as const, state: 'completed' as const }
  }
  // Handed over, yet the agent may still refuse it later; only a compaction row says it ran.
  const unknown = {
    ...started,
    value: { command: 'compact' as const, state: 'unknown' as const, error: 'May not have run.' }
  }
  const nextResult: { current: 'started' | 'refused' | 'unknown' } = { current: 'started' }
  const conversationCommand = vi.fn(async () => {
    const result = { started, refused, unknown }[nextResult.current]
    nextResult.current = 'started'
    return result
  })
  const blocked = { queued: options.queuedCount ?? 0, pending: options.pendingCount ?? 0 }
  const record: {
    providerContextBoundary?: { operationId: string }
    options: Record<string, string>
  } & Record<string, unknown> = {
    sessionId,
    provider: options.provider,
    options: {},
    location: { workspaceId: 'ws-1', executionHostId: 'local' },
    providerHandleChain: [],
    launchedAccount: undefined,
    runtimeFence: 1
  }
  // What the whole conversation last reported, possibly from an earlier turn or model.
  const session = { usage: options.contextUsage ?? {} }
  let turn = { turnId: 'turn-1', state: 'completed' as const, contextUsage: session.usage }
  const appendItem = vi.fn(async () => {})
  const journal = {
    appendItem,
    readWork: async () => ({ activeTurn: false, actionablePrompt: false }),
    reads: {
      newestTurn: async () => turn,
      pendingSubmissions: async () => Array.from({ length: blocked.pending }, () => ({})),
      optionsContext: async () => ({ contextUsage: session.usage })
    },
    queuedMessages: {
      list: async () => Array.from({ length: blocked.queued }, () => ({}))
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
    blocked,
    nextResult,
    session,
    /** A normal turn finishing with `next` as its own context usage. */
    turn: async (
      next: AgentSessionContextUsage,
      extra?: {
        outcome?: 'success' | 'failure'
        awaitingUser?: true
        /** What the conversation as a whole reports instead, e.g. from an earlier turn. */
        session?: AgentSessionContextUsage
      }
    ) => {
      turns += 1
      session.usage = extra?.session ?? next
      turn = { turnId: `turn-${turns}`, state: 'completed', contextUsage: next }
      emit(turn.turnId, extra)
      await vi.advanceTimersByTimeAsync(60)
    },
    /** Usage the agent writes onto the turn after it already finished. */
    lateUsage: (next: AgentSessionContextUsage) => {
      session.usage = next
      turn = { ...turn, contextUsage: next }
    },
    /** Our `/compact` ran: its compaction row commits and its command turn ends. */
    compacted: async () => {
      handle.compacted(sessionId)
      emit(`compact:cmd-${turns}`)
      await vi.advanceTimersByTimeAsync(60)
    },
    /** A compaction Orca didn't ask for (the person's or the agent's own) commits its row. */
    manualCompact: async () => {
      await vi.advanceTimersByTimeAsync(61_000)
      handle.compacted(sessionId)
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

  // Off by default, so picking the values the default-on agents use must still be stored.
  it('stores a hand-picked 50%/200k for an agent that is off by default', () => {
    expect(nativeChatAutoCompactPolicy({}, 'opencode')).toBeNull()
    const picked = updateNativeChatAutoCompactPolicy({}, 'opencode', {
      percent: 50,
      maxTokens: 200_000
    })
    expect(picked).toEqual({ opencode: { percent: 50, maxTokens: 200_000 } })
    expect(
      nativeChatAutoCompactPolicy({ nativeChatAutoCompactThresholds: picked }, 'opencode')
    ).toEqual({ percent: 50, maxTokens: 200_000, source: 'custom' })
    expect(
      updateNativeChatAutoCompactPolicy(picked, 'opencode', { percent: null, maxTokens: null })
    ).toEqual({})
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

  // Every non-Claude report lacks autoCompactAtTokens; reading it as "turned off" disabled the default.
  it('fires by default on the reports Codex and Pi actually write', async () => {
    vi.useFakeTimers()
    for (const [provider, reading] of [
      ['codex', codexReading],
      ['pi', piReading]
    ] as const) {
      const harness = createHarness({ provider })
      await harness.turn(reading(99_000, 200_000))
      expect(harness.conversationCommand).not.toHaveBeenCalled()
      await harness.turn(reading(101_000, 200_000))
      expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
      harness.handle.dispose()
    }
  })

  it('does nothing without any numbers', async () => {
    vi.useFakeTimers()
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
    // Picking the default values by hand is still the default.
    harness.settings.current = {
      nativeChatAutoCompactThresholds: updateNativeChatAutoCompactPolicy(
        { claude: { percent: 60, maxTokens: null } },
        'claude',
        { percent: 50, maxTokens: 200_000 }
      )
    }
    await harness.turn(claudeReport(150_000, 200_000))
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    harness.settings.current = {
      nativeChatAutoCompactThresholds: { claude: { percent: 50, maxTokens: null } }
    }
    await harness.turn(claudeReport(150_000, 200_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
  })

  // Claude's report lands seconds after its turn; an estimate alone can't tell whether it compacts itself.
  it('waits for Claude to report before acting on the default policy', async () => {
    vi.useFakeTimers()
    const estimateOnly = createHarness({ provider: 'claude' })
    await estimateOnly.turn(estimate(150_000, 200_000))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(estimateOnly.conversationCommand).not.toHaveBeenCalled()
    estimateOnly.handle.dispose()

    const reported = createHarness({ provider: 'claude' })
    await reported.turn(estimate(150_000, 200_000))
    reported.lateUsage(claudeReport(150_000, 200_000))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reported.conversationCommand).not.toHaveBeenCalled()
    await reported.turn(estimate(150_000, 200_000))
    reported.lateUsage(claudeReport(150_000, 200_000, 180_000))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reported.conversationCommand).toHaveBeenCalledTimes(1)
    reported.handle.dispose()
  })

  // A report that misses its turn's wait is read with the next turn instead of acting late on its own.
  it('reads a Claude report that arrives after the wait with the next turn', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ provider: 'claude' })
    await harness.turn(estimate(150_000, 200_000))
    await vi.advanceTimersByTimeAsync(10_000)
    harness.lateUsage(claudeReport(150_000, 200_000, 180_000))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    await harness.turn(estimate(160_000, 200_000))
    harness.lateUsage(claudeReport(160_000, 200_000, 180_000))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
  })

  // Grok may report billed usage summed over tool loops instead of its live context.
  it('never compacts Grok by size, even with a policy stored for it', async () => {
    vi.useFakeTimers()
    const billed = (inputTokens: number): AgentSessionContextUsage => ({
      window: { tokens: 256_000, capturedAt: Date.now() },
      used: grokBilledUsed({ usage: { input_tokens: inputTokens } }, Date.now())
    })
    const harness = createHarness({
      provider: 'grok',
      settings: { nativeChatAutoCompactThresholds: { grok: { percent: 50, maxTokens: 100_000 } } }
    })
    await harness.turn(billed(400_000))
    await harness.turn(billed(20_000))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    harness.handle.dispose()
  })

  it('leaves ACP agents alone by default and compacts them once set', async () => {
    vi.useFakeTimers()
    const reading = () => acpWindowUsage({ used: 150_000, size: 200_000 }, Date.now())
    const harness = createHarness({ provider: 'antigravity' })
    await harness.turn(reading())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    harness.settings.current = {
      nativeChatAutoCompactThresholds: updateNativeChatAutoCompactPolicy({}, 'antigravity', {
        percent: 50,
        maxTokens: 200_000
      })
    }
    await harness.turn(reading())
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
  })

  // The conversation-wide reading may be an earlier turn's, or measured against another model.
  it('reads only the turn itself, and its window only when the turn carries one', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ provider: 'pi' })
    await harness.turn(estimate(90_000), { session: estimate(150_000, 200_000) })
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    // A model switch before the first check: this turn has no window, so only the 200k cap applies.
    await harness.turn(estimate(150_000), { session: estimate(150_000, 200_000, 1) })
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    await harness.turn(piReading(150_000, 1_000_000))
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    await harness.turn(piReading(150_000, 200_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
  })

  it('records nothing for a refused compaction and retries on the next turn', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ provider: 'codex' })
    harness.nextResult.current = 'refused'
    await harness.turn(codexReading(150_000, 200_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    await harness.turn(codexReading(160_000, 200_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(2)
    expect(harness.appendItem).not.toHaveBeenCalled()
    harness.handle.dispose()
  })

  // Handed over, then refused by the agent or never confirmed: no row, so no count and no measure.
  it('counts and measures a compaction only once its row commits', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ provider: 'codex' })
    harness.nextResult.current = 'unknown'
    await harness.turn(codexReading(150_000, 200_000))
    await harness.turn(codexReading(160_000, 200_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    for (let round = 0; round < 4; round += 1) {
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await harness.turn(codexReading(160_000, 200_000))
    }
    expect(harness.conversationCommand).toHaveBeenCalledTimes(5)
    expect(harness.appendItem).not.toHaveBeenCalled()
    harness.handle.dispose()
  })

  // Bots and workers get the next message right after a turn ends; compaction must not cut in.
  it('lets back-to-back dispatches through and compacts only once the chat settles', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ provider: 'codex' })
    void harness.turn(codexReading(150_000, 200_000))
    harness.blocked.pending = 1
    await vi.advanceTimersByTimeAsync(100)
    harness.blocked.pending = 0
    harness.blocked.queued = 1
    await harness.turn(codexReading(160_000, 200_000))
    expect(harness.conversationCommand).not.toHaveBeenCalled()
    harness.blocked.queued = 0
    await harness.turn(codexReading(170_000, 200_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    expect(harness.conversationCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ command: 'compact', idle: true })
    )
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

    // A refused /compact writes no row, so the pause holds.
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await harness.turn(estimate(64_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)

    await harness.manualCompact()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await harness.turn(estimate(64_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(2)
    await harness.compacted()
    await harness.turn(estimate(62_000))
    harness.record.options = { effort: 'high' }
    await harness.turn(estimate(64_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(2)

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

  it('waits out the cooldown between compactions', async () => {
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
    harness.handle.dispose()
  })

  it('pauses after three compactions in a row that each shrink but never get under', async () => {
    vi.useFakeTimers()
    const harness = createHarness({
      provider: 'codex',
      settings: { nativeChatAutoCompactThresholds: { codex: 50_000 } }
    })
    for (const [before, after] of [
      [200_000, 150_000],
      [150_000, 110_000],
      [110_000, 80_000]
    ] as const) {
      await harness.turn(estimate(before))
      await harness.compacted()
      await harness.turn(estimate(after))
      await vi.advanceTimersByTimeAsync(5 * 60_000)
    }
    expect(harness.conversationCommand).toHaveBeenCalledTimes(3)
    expect(harness.appendItem).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
  })

  // A later revision of the same row (adding its sizes) must not read as a second, manual one.
  it('counts a compaction row committed twice once', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ provider: 'codex' })
    await harness.turn(estimate(110_000, 200_000))
    await harness.compacted()
    await harness.compacted()
    await harness.turn(estimate(95_000, 200_000))
    expect(harness.appendItem).toHaveBeenCalledTimes(1)
    harness.handle.dispose()
  })

  it('resumes a pause only below its point and the threshold, in the same unit', () => {
    let clock = 0
    const guard = createAutoCompactGuard(() => clock)
    const tokens = (used: number) =>
      ({ used, threshold: 100_000, unit: 'tokens', capturedAt: clock }) as const
    guard.sent('s', 'k', { used: 160_000, unit: 'tokens' })
    guard.compacted('s')
    expect(guard.decide('s', 'k', tokens(150_000))).toEqual({ kind: 'pause', reason: 'no-shrink' })
    clock += 10 * 60_000
    expect(guard.decide('s', 'k', { ...tokens(10), unit: 'percent', threshold: 50 })).toEqual({
      kind: 'skip'
    })
    expect(guard.holdsOff('s', 'k')).toBe(true)
    expect(guard.decide('s', 'k', tokens(120_000))).toEqual({ kind: 'skip' })
    expect(guard.holdsOff('s', 'k')).toBe(true)
    expect(guard.decide('s', 'k', tokens(90_000))).toEqual({ kind: 'skip' })
    expect(guard.holdsOff('s', 'k')).toBe(false)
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

  it('holds idle-cache compaction within the cooldown of a threshold compaction', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_760_000_000_000)
    const harness = createHarness({
      provider: 'claude',
      idleEnabled: true,
      settings: { nativeChatAutoCompactThresholds: { claude: 200_000 } },
      promptCacheClock: {
        requestedAt: Date.now() - 53.9 * 60_000,
        ttlMs: 60 * 60_000,
        contextTokens: 230_000
      }
    })
    await harness.turn(claudeReport(230_000, 1_000_000, 900_000))
    expect(harness.conversationCommand).toHaveBeenCalledTimes(1)
    // No fresh reading yet, so the threshold check skips and leaves the cache timer to decide.
    await harness.turn({ used: { kind: 'unknown', capturedAt: Date.now() } })
    await vi.advanceTimersByTimeAsync(60_000)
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
