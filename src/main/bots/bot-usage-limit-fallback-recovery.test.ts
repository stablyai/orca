import { describe, expect, it, vi } from 'vitest'
import type { BotFallbackEntryInput } from '../../shared/bot-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  BotUsageLimitFallbackCoordinator,
  createBotUsageLimitFallbackRunner,
  handleBotUsageLimitFallback,
  runBotFallbackSweepPass,
  type BotUsageLimitFallbackRunner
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

const acceptedSend = {
  ok: true as const,
  replayed: false,
  fence: 3,
  cursor: { epoch: 'e1', sequence: 1 },
  value: {
    clientMessageId: 'm1',
    queued: { messageId: 'm1', position: 0, state: 'waiting' as const }
  }
}

function makeHarness(options: {
  fallbackAgents: BotFallbackEntryInput[]
  switchChatProvider?: (
    record: () => AgentSessionRecord,
    set: (r: AgentSessionRecord) => void
  ) => unknown
  send?: () => Promise<unknown>
  appendItem?: () => Promise<unknown>
}) {
  const coordinator = new BotUsageLimitFallbackCoordinator()
  let record = makeRecord()
  const set = (next: AgentSessionRecord) => {
    record = next
  }
  const moveTo = (provider: string) => {
    record = {
      ...record,
      provider,
      lease: { ...record.lease, runtimeFence: record.lease.runtimeFence + 1 }
    }
    return record
  }
  const switchChatProvider = vi.fn(async (_id: string, target: { provider: string }) => {
    if (options.switchChatProvider) {
      return options.switchChatProvider(() => record, set)
    }
    return { ok: true as const, record: moveTo(target.provider) }
  })
  const send = vi.fn(options.send ?? (async () => acceptedSend))
  const appendItem = vi.fn(options.appendItem ?? (async () => undefined))
  const logger = { warn: vi.fn(), error: vi.fn() }
  const deps = {
    coordinator,
    botByHome: () => ({ id: 'bot-1', name: 'Reviewer', fallbackAgents: options.fallbackAgents }),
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake returns the outcome shape the coordinator reads.
    switchChatProvider: switchChatProvider as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake resolves the accepted-send shape the coordinator reads.
    send: send as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: note writer reads only store.getConversation and journal.appendItem.
    hostForNote: {
      deps: {
        store: {
          getRecord: () => record,
          getConversation: () => ({ currentFence: record.lease.runtimeFence })
        }
      },
      conversation: async () => ({ journal: { appendItem } })
    } as never,
    publish: vi.fn(),
    logger,
    now: () => NOW
  }
  return {
    deps,
    coordinator,
    switchChatProvider,
    send,
    appendItem,
    logger,
    moveTo,
    getRecord: () => record
  }
}

function cutInput(blocked: string[] = ['claude'], resetsAt = NOW + 600_000) {
  return {
    sessionId: 'orca_session_id:chat-1',
    cut: { turnItemId: 'turn-1', resetsAt, chain: 0 },
    blockedProviders: new Set(blocked)
  }
}

describe('fallback exhausted notice reset time', () => {
  it('ignores the reset of an agent no longer in fallbackAgents', () => {
    const coordinator = new BotUsageLimitFallbackCoordinator()
    // Grok was removed from the list after it was noted: its 2 min reset is not one to wait for.
    coordinator.recordExhausted('chat', 'grok', NOW + 120_000, NOW)
    coordinator.recordExhausted('chat', 'codex', NOW + 480_000, NOW)
    coordinator.recordExhausted('chat', 'claude', NOW + 600_000, NOW)
    const pick = coordinator.pickNextFallback({
      sessionId: 'chat',
      currentAgent: 'claude',
      fallbackAgents: ['claude', 'codex'],
      blockedProviders: new Set(['claude', 'codex']),
      supportsAgent: () => true,
      now: NOW
    })
    expect(pick).toEqual({
      kind: 'exhausted',
      earliestResetsAt: NOW + 480_000,
      exhaustedAgents: ['claude', 'codex']
    })
  })

  it('uses reset times other chats reported for globally blocked providers', () => {
    const coordinator = new BotUsageLimitFallbackCoordinator()
    coordinator.recordExhausted('chat', 'claude', NOW + 600_000, NOW)
    const pick = coordinator.pickNextFallback({
      sessionId: 'chat',
      currentAgent: 'claude',
      fallbackAgents: ['claude', 'codex'],
      blockedProviders: new Set(['claude', 'codex']),
      blockedResets: new Map([['codex', NOW + 120_000]]),
      supportsAgent: () => true,
      now: NOW
    })
    expect(pick).toMatchObject({ kind: 'exhausted', earliestResetsAt: NOW + 120_000 })
  })
})

describe('handleBotUsageLimitFallback recovery', () => {
  it('sends the exhausted notice again after its journal write failed', async () => {
    const appendItem = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValue(undefined)
    const h = makeHarness({ fallbackAgents: ['claude', 'codex'], appendItem })
    const input = cutInput(['claude', 'codex'])
    expect(await handleBotUsageLimitFallback(h.deps, input)).toBe(false)
    expect(await handleBotUsageLimitFallback(h.deps, input)).toBe(false)
    expect(h.appendItem).toHaveBeenCalledTimes(2)
    // Written once it succeeds: a third pass stays quiet.
    expect(await handleBotUsageLimitFallback(h.deps, input)).toBe(false)
    expect(h.appendItem).toHaveBeenCalledTimes(2)
  })

  it('continues on the new provider when the switch rejects after committing it', async () => {
    const h = makeHarness({
      fallbackAgents: ['claude', 'codex'],
      switchChatProvider: (_record, set) => {
        set(makeRecord({ provider: 'codex' }))
        throw new Error('divider write failed')
      }
    })
    expect(await handleBotUsageLimitFallback(h.deps, cutInput())).toBe(true)
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.logger.warn).toHaveBeenCalledWith(
      'bot fallback switch rejected',
      expect.objectContaining({ agent: 'codex' })
    )
  })

  it('tries the next candidate when a rejected switch did not commit', async () => {
    const h = makeHarness({ fallbackAgents: ['claude', 'codex', 'grok'] })
    h.switchChatProvider.mockRejectedValueOnce(new Error('boom'))
    expect(await handleBotUsageLimitFallback(h.deps, cutInput())).toBe(true)
    expect(h.switchChatProvider).toHaveBeenCalledTimes(2)
    expect(h.getRecord().provider).toBe('grok')
    expect(h.send).toHaveBeenCalledTimes(1)
  })

  it('retries a refused continue on the selected provider in a later pass', async () => {
    const refusal = { ok: false as const, refusal: { code: 'busy' } }
    const send = vi
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce(refusal)
      .mockResolvedValue(acceptedSend)
    const h = makeHarness({ fallbackAgents: ['claude', 'codex'], send })
    expect(await handleBotUsageLimitFallback(h.deps, cutInput())).toBe(true)
    expect(h.send).toHaveBeenCalledTimes(1)
    // Same cut, still on codex: the retry sends the continue, and does not switch again.
    expect(await handleBotUsageLimitFallback(h.deps, cutInput())).toBe(true)
    expect(h.send).toHaveBeenCalledTimes(2)
    expect(h.switchChatProvider).toHaveBeenCalledTimes(1)
    // Accepted: nothing is owed any more.
    expect(await handleBotUsageLimitFallback(h.deps, cutInput())).toBe(false)
    expect(h.send).toHaveBeenCalledTimes(2)
  })

  it.each(['busy', 'not_found'])(
    'leaves the fallbacks usable when the chat answers %s to the switch',
    async (code) => {
      const h = makeHarness({ fallbackAgents: ['claude', 'codex', 'grok'] })
      h.switchChatProvider.mockResolvedValueOnce({ ok: false, code, message: code } as never)
      expect(await handleBotUsageLimitFallback(h.deps, cutInput())).toBe(false)
      expect(h.switchChatProvider).toHaveBeenCalledTimes(1)
      expect(h.appendItem).not.toHaveBeenCalled()
      // The chat state was passing: the next pass switches to the first fallback.
      expect(await handleBotUsageLimitFallback(h.deps, cutInput())).toBe(true)
      expect(h.getRecord().provider).toBe('codex')
    }
  )

  it('does not repeat a continue whose send threw, since it may have been accepted', async () => {
    const send = vi.fn<() => Promise<unknown>>().mockRejectedValue(new Error('lost reply'))
    const h = makeHarness({ fallbackAgents: ['claude', 'codex'], send })
    expect(await handleBotUsageLimitFallback(h.deps, cutInput())).toBe(true)
    expect(await handleBotUsageLimitFallback(h.deps, cutInput())).toBe(false)
    expect(h.send).toHaveBeenCalledTimes(1)
  })
})

describe('createBotUsageLimitFallbackRunner', () => {
  it('forgets every chat when cleared, so a later run notices again', async () => {
    const h = makeHarness({ fallbackAgents: ['claude', 'codex'] })
    const context = {
      deps: {
        botByHome: h.deps.botByHome,
        store: h.deps.store,
        logger: h.logger,
        agents: { definition: () => ({}) },
        adapter: {}
      },
      now: h.deps.now
    }
    const note = h.deps.hostForNote as unknown as { deps: unknown; conversation: unknown }
    const host = {
      mutations: { switchChatProvider: h.switchChatProvider },
      send: h.send,
      deps: note.deps,
      conversation: note.conversation
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runner reads only these members.
    const runner = createBotUsageLimitFallbackRunner(context as never, host as never, {
      publishStatus: vi.fn()
    })
    const input = cutInput(['claude', 'codex'])
    expect(await runner.run(input)).toBe(false)
    expect(h.appendItem).toHaveBeenCalledTimes(1)
    runner.clear()
    expect(await runner.run(input)).toBe(false)
    expect(h.appendItem).toHaveBeenCalledTimes(2)
  })
})

describe('runBotFallbackSweepPass', () => {
  const cut = { turnItemId: 'turn-1', resetsAt: NOW + 600_000, chain: 0 }
  const holds = {
    withSwitchReset: <T>(_id: string, c: T) => c,
    verdict: () => ({ unknownReset: false, resetsAt: NOW + 600_000 })
  }
  const tracker = {
    providers: () => new Set(['claude']),
    resets: () => new Map([['claude', NOW + 600_000]])
  }
  const cold = { readForSweep: async () => cut }
  const makeRunner = () => {
    const run = vi.fn(async () => true)
    const runner: BotUsageLimitFallbackRunner = { run, retain: vi.fn(), clear: vi.fn() }
    return { run, runner }
  }

  it('refreshes attribution before it reads the quota block, and skips a chat that is free again', async () => {
    const { run, runner } = makeRunner()
    let freed = false
    const switched = await runBotFallbackSweepPass(
      runner,
      ['a'],
      tracker,
      cold,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these two members.
      {
        withSwitchReset: holds.withSwitchReset,
        verdict: () => ({ unknownReset: false, resetsAt: freed ? NOW : NOW + 600_000 })
      } as never,
      () => NOW,
      {
        refreshAttribution: async () => {
          freed = true
        }
      }
    )
    expect(freed).toBe(true)
    expect(run).not.toHaveBeenCalled()
    expect(switched.size).toBe(0)
  })

  it('skips chats whose continuation controls are off', async () => {
    const { run, runner } = makeRunner()
    await runBotFallbackSweepPass(
      runner,
      ['a'],
      tracker,
      cold,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these two members.
      holds as never,
      () => NOW,
      { isContinuable: () => false }
    )
    expect(run).not.toHaveBeenCalled()
  })

  it('passes the blocked providers reset times, and stops at the per-pass switch budget', async () => {
    const { run, runner } = makeRunner()
    const switched = await runBotFallbackSweepPass(
      runner,
      ['a', 'b', 'c'],
      tracker,
      cold,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only these two members.
      holds as never,
      () => NOW,
      { maxSwitches: 2 }
    )
    expect(run).toHaveBeenCalledTimes(2)
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ blockedResets: new Map([['claude', NOW + 600_000]]) })
    )
    expect([...switched]).toEqual(['a', 'b'])
  })
})
