import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { BotModelRelay } from '#shared/bots/bot-model-relay'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { RpcContext } from '../runtime/rpc/core'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import { makeTestBot } from './core/bot.test-fixture'
import { BotModelRelayController } from './bot-model-relay-controller'
import { subscribeBotModelRelayClaimEnded } from './bot-model-relay-registry'
import { BotModelRelayStore, type ModelRelayStoreIo } from './bot-model-relay-store'

const NOW = 1_000

function memoryIo(): ModelRelayStoreIo & { text: string | null } {
  const io: ModelRelayStoreIo & { text: string | null } = {
    text: null,
    read: () => io.text,
    write: async (text: string) => {
      io.text = text
    }
  }
  return io
}

function relay(overrides: Partial<BotModelRelay> = {}): BotModelRelay {
  return {
    enabled: true,
    backups: [
      {
        slot: 2,
        enabled: true,
        agent: 'antigravity',
        launch: { model: 'gemini-pro', options: { effort: 'high' } }
      },
      {
        slot: 3,
        enabled: true,
        agent: 'claude',
        launch: { model: 'opus' }
      }
    ],
    ...overrides
  }
}

describe('BotModelRelayController review regressions', () => {
  it('continues two concurrently failing chats on Model 2 and returns false without polling for awaitingUser turns', async () => {
    const bot = makeTestBot({
      id: 'bot-concurrent',
      agent: 'codex',
      launch: { model: 'gpt-6' },
      modelRelay: relay()
    })
    const store = new BotModelRelayStore(memoryIo(), () => NOW)
    const subs = new Map<string, { emit: (event: unknown) => void }>()
    const records = new Map([
      [
        's1',
        {
          provider: 'codex',
          options: { model: 'gpt-6' },
          location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) },
          lease: { runtimeFence: 1 }
        }
      ],
      [
        's2',
        {
          provider: 'codex',
          options: { model: 'gpt-6' },
          location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) },
          lease: { runtimeFence: 1 }
        }
      ]
    ])
    const sends: { sessionId: string; agent?: string }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub for concurrent failover regression.
    const host = {
      deps: { store: { getRecord: (id: string) => records.get(id) ?? null } },
      subscribeTurnCompletions: (sub: { id: string; emit: (event: unknown) => void }) => {
        subs.set(sub.id, sub)
        return () => subs.delete(sub.id)
      },
      journalReads: async () => ({
        item: async () => null,
        namedTurn: async (turnId: string) => ({
          scope: { kind: 'turn' as const, turnItemId: `orca:${turnId}` },
          removed: false
        })
      }),
      send: async (
        _caller: unknown,
        params: { envelope: { sessionId: string }; targetSelection?: { agent: string } }
      ) => {
        sends.push({ sessionId: params.envelope.sessionId, agent: params.targetSelection?.agent })
        return { ok: true, value: {} }
      },
      conversation: async () => ({ journal: { appendItem: async () => {} } }),
      currentWork: async () => null
    } as unknown as StructuredAgentSessionHost
    const controller = new BotModelRelayController({
      bots: () => [bot],
      store,
      host: () => host,
      watchHost: () => () => {},
      now: () => NOW,
      tickMs: 60 * 60_000,
      log: () => {}
    })
    const emit = (sessionId: string, turnId: string, awaitingUser?: boolean) => {
      for (const sub of subs.values()) {
        sub.emit({
          type: 'completion',
          completion: {
            scope: {
              workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
              executionHostId: 'local'
            },
            sessionId,
            turnId,
            outcome: 'failure',
            completedAt: NOW,
            ...(awaitingUser ? { awaitingUser: true } : {}),
            failure: { kind: 'usageLimitReached' }
          }
        })
      }
    }
    const timerSpy = vi.spyOn(globalThis, 'setTimeout')
    try {
      controller.start()
      emit('s1', 't1')
      emit('s2', 't2')
      await vi.waitFor(() => expect(sends).toHaveLength(2))
      expect(sends.map((entry) => entry.agent)).toEqual(['antigravity', 'antigravity'])
      expect(store.get(bot.id).activeSlot).toBe(2)

      // An awaitingUser failure is declined immediately without entering the 5s polling loop.
      emit('s1', 't-await', true)
      timerSpy.mockClear()
      expect(await controller.turnTakenOver('s1', ['t-await'])).toBe(false)
      expect(timerSpy).not.toHaveBeenCalled()
    } finally {
      timerSpy.mockRestore()
      controller.dispose()
    }
  })

  it('records paused task when Automatic relay is off and preserves durable pause when host is absent', async () => {
    const bot = makeTestBot({
      id: 'bot-manual',
      agent: 'codex',
      launch: { model: 'gpt-6' },
      modelRelay: relay({ enabled: false })
    })
    const store = new BotModelRelayStore(memoryIo(), () => NOW)
    const subs = new Map<string, { emit: (event: unknown) => void }>()
    const records = new Map([
      [
        's1',
        {
          provider: 'codex',
          options: { model: 'gpt-6' },
          location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) },
          lease: { runtimeFence: 1 }
        }
      ]
    ])
    const sends: { agent?: string }[] = []
    let activeHost: StructuredAgentSessionHost | null =
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub for manual pause regression.
      {
        deps: { store: { getRecord: (id: string) => records.get(id) ?? null } },
        subscribeTurnCompletions: (sub: { id: string; emit: (event: unknown) => void }) => {
          subs.set(sub.id, sub)
          return () => subs.delete(sub.id)
        },
        journalReads: async () => ({
          item: async () => null,
          namedTurn: async (turnId: string) => ({
            scope: { kind: 'turn' as const, turnItemId: `orca:${turnId}` },
            removed: false
          })
        }),
        send: async (_caller: unknown, params: { targetSelection?: { agent: string } }) => {
          sends.push({ agent: params.targetSelection?.agent })
          return { ok: true, value: {} }
        },
        conversation: async () => ({ journal: { appendItem: async () => {} } }),
        currentWork: async () => null
      } as unknown as StructuredAgentSessionHost
    const controller = new BotModelRelayController({
      bots: () => [bot],
      store,
      host: () => activeHost,
      watchHost: () => () => {},
      now: () => NOW,
      tickMs: 60 * 60_000,
      log: () => {}
    })
    try {
      controller.start()
      for (const sub of subs.values()) {
        sub.emit({
          type: 'completion',
          completion: {
            scope: {
              workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
              executionHostId: 'local'
            },
            sessionId: 's1',
            turnId: 't1',
            outcome: 'failure',
            completedAt: NOW,
            failure: { kind: 'usageLimitReached' }
          }
        })
      }
      await vi.waitFor(() => expect(store.get(bot.id).halted?.turnId).toBe('t1'))
      expect(sends).toHaveLength(0)

      // Switching without a host preserves the durable pause.
      const savedHost = activeHost
      activeHost = null
      const withoutHost = await controller.switchSlot(bot.id, 2)
      expect(withoutHost.state.halted?.turnId).toBe('t1')

      // Switching once the host is attached sends the continuation and clears halted.
      activeHost = savedHost
      const resumed = await controller.switchSlot(bot.id, 2)
      expect(resumed.state.activeSlot).toBe(2)
      expect(resumed.state.halted).toBeUndefined()
      expect(sends).toEqual([{ agent: 'antigravity' }])
    } finally {
      controller.dispose()
    }
  })

  it('aborts superseded continuations cleanly, awaits audit before nextSends, invalidates switchback on concurrent work, and preserves override', async () => {
    const store = new BotModelRelayStore(memoryIo(), () => NOW)
    const bot = makeTestBot({
      id: 'bot-edge-cases',
      agent: 'codex',
      launch: { model: 'gpt-6' },
      modelRelay: relay()
    })
    const subs = new Map<
      string,
      { emit: (event: unknown) => void; onObserved?: (id: string, running: boolean) => void }
    >()
    const records = new Map([
      [
        's1',
        {
          provider: 'codex',
          options: { model: 'gpt-6' },
          location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) },
          lease: { runtimeFence: 1 }
        }
      ]
    ])
    let sendMode: 'superseded' | 'ok' = 'superseded'
    let onWorkCheck: (() => void) | null = null
    const order: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub for edge-case assertions.
    const host = {
      deps: { store: { getRecord: (id: string) => records.get(id) ?? null } },
      subscribeTurnCompletions: (sub: {
        id: string
        emit: (event: unknown) => void
        onObserved?: (id: string, running: boolean) => void
      }) => {
        subs.set(sub.id, sub)
        return () => subs.delete(sub.id)
      },
      journalReads: async () => ({
        item: async () => null,
        namedTurn: async (turnId: string) => ({
          scope: { kind: 'turn' as const, turnItemId: `orca:${turnId}` },
          removed: false
        })
      }),
      send: async () =>
        sendMode === 'superseded'
          ? {
              ok: false,
              refusal: {
                code: 'agent_session_operation_invalid',
                details: { reason: 'continuationSuperseded' },
                message: 'superseded'
              }
            }
          : { ok: true, value: {} },
      conversation: async () => ({
        journal: {
          appendItem: async () => {
            order.push(`audit:${controller.nextSendForTurn('s1', 't-auth') ? 'after' : 'before'}`)
          }
        }
      }),
      currentWork: async () => {
        if (onWorkCheck) {
          const fn = onWorkCheck
          onWorkCheck = null
          fn()
        }
        return null
      }
    } as unknown as StructuredAgentSessionHost
    const controller = new BotModelRelayController({
      bots: () => [bot],
      store,
      host: () => host,
      watchHost: () => () => {},
      networkReachable: async () => false,
      networkPollMs: 1,
      now: () => NOW,
      tickMs: 60 * 60_000,
      log: () => {}
    })
    const terminalEvents: string[] = []
    const unsubTerminal = subscribeBotModelRelayClaimEnded((event) => {
      terminalEvents.push(`${event.sessionId}:${event.failedTurnId}:${event.outcome}`)
    })
    const emitFailure = (turnId: string, failure: unknown) => {
      for (const sub of subs.values()) {
        sub.emit({
          type: 'completion',
          completion: {
            scope: {
              workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
              executionHostId: 'local'
            },
            sessionId: 's1',
            turnId,
            outcome: 'failure',
            completedAt: NOW,
            failure
          }
        })
      }
    }
    try {
      controller.start()
      emitFailure('t-sup', { kind: 'usageLimitReached' })
      await vi.waitFor(() => expect(controller.claimForTurn('s1', 't-sup')?.state).toBe('aborted'))
      expect(store.get(bot.id).activeSlot).toBe(1)
      expect(store.get(bot.id).cooldowns).toEqual({})
      expect(terminalEvents).toContain('s1:t-sup:aborted')

      // Auth failure without lost-connection evidence must not stall on unreachable public probe;
      // audit row settles before nextSendForTurn becomes visible.
      sendMode = 'ok'
      emitFailure('t-auth', { kind: 'notSignedIn' })
      await vi.waitFor(() => expect(controller.nextSendForTurn('s1', 't-auth')).toBeDefined())
      expect(store.get(bot.id).activeSlot).toBe(2)
      expect(order).toEqual(['audit:before'])

      // Work starting during currentWork invalidates switchback; otherwise switchback keeps override.
      store.update(bot.id, (current) => ({
        ...current,
        cooldowns: {},
        override: {
          agent: 'opencode',
          launch: { model: 'custom-model' },
          sessionId: 'home-chat',
          at: NOW
        },
        switchback: {
          targetSlot: 1,
          sourceSlot: 2,
          armedAt: NOW,
          sessions: ['s1'],
          completedAt: NOW
        }
      }))
      controller.claimForTurn('s1', 't-auth')!.state = 'resolved'
      onWorkCheck = () => subs.forEach((sub) => sub.onObserved?.('s1', true))
      await controller.tick(NOW + 10)
      expect(store.get(bot.id).activeSlot).toBe(2)

      store.update(bot.id, (current) => ({
        ...current,
        switchback: current.switchback
          ? { ...current.switchback, completedAt: NOW + 15 }
          : undefined
      }))
      await controller.tick(NOW + 20)
      expect(store.get(bot.id).activeSlot).toBe(1)
      expect(store.get(bot.id).override?.launch?.model).toBe('custom-model')
    } finally {
      unsubTerminal()
      controller.dispose()
    }
  })

  it('gates startup hydration on backups, caps 35-day timers, and syncs chats on config removal', async () => {
    let readCalls = 0
    const plainBot = makeTestBot({ id: 'bot-no-relay', agent: 'codex' })
    const store = new BotModelRelayStore(
      {
        readAsync: async () => {
          readCalls += 1
          return null
        },
        write: async () => {}
      },
      () => NOW
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host stub for attachHost.
    const host = {
      subscribeTurnCompletions: () => () => {}
    } as unknown as StructuredAgentSessionHost
    const synced: { from: number; to: number; hasPrev: boolean }[] = []
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const controller = new BotModelRelayController({
      bots: () => [plainBot],
      store,
      host: () => host,
      watchHost: () => () => {},
      onActiveSlotChanged: (_botId, from, to, _bot, opts) => {
        synced.push({ from, to, hasPrev: opts?.previousRelay !== undefined })
      },
      now: () => NOW,
      log: () => {}
    })
    try {
      controller.start()
      expect(readCalls).toBe(0)

      const prevRelay = relay()
      plainBot.modelRelay = prevRelay
      await controller.switchSlot(plainBot.id, 2)
      setTimeoutSpy.mockClear()
      store.update(plainBot.id, (current) => ({
        ...current,
        cooldowns: {
          '1': { until: NOW + 35 * 24 * 60 * 60_000, at: NOW, reason: 'usage_limit' }
        }
      }))
      const delays = setTimeoutSpy.mock.calls.map((call) => Number(call[1]))
      expect(delays.some((d) => d === 2_147_483_647)).toBe(true)
      expect(delays.every((d) => d <= 2_147_483_647)).toBe(true)

      synced.length = 0
      delete plainBot.modelRelay
      const cleared = await controller.setConfig(plainBot.id, null, prevRelay)
      expect(cleared.state.activeSlot).toBe(1)
      expect(synced).toEqual([{ from: 2, to: 1, hasPrev: true }])
    } finally {
      setTimeoutSpy.mockRestore()
      controller.dispose()
    }
  })

  it('rejects teammate modelRelay writes in bots.update and handles combined/no-op primary updates', async () => {
    const bot = makeTestBot({ id: 'bot-rpc-gate', agent: 'codex', launch: { model: 'gpt-6' } })
    let persisted = bot
    const calls: string[] = []
    const makeCtx = (isTeammate: boolean): RpcContext =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext for updateBot gate checks.
      ({
        caller: isTeammate ? { kind: 'paired-device', deviceId: 'dev-1' } : { kind: 'desktop' },
        callerScope: isTeammate
          ? { kind: 'bot-share', botId: bot.id, accountId: 'teammate-1', deviceId: 'dev-1' }
          : undefined,
        runtime: {
          requireStore: () => ({ getSettings: () => ({}) }),
          bots: {
            list: () => [persisted],
            update: async (
              _id: string,
              updater: (current: Bot) => Partial<Bot> | null
            ): Promise<Bot> => {
              const patch = updater(persisted)
              if (patch) {
                const next = { ...persisted, ...patch }
                if (patch.launch === null) {
                  delete next.launch
                }
                persisted = next
              }
              return persisted
            }
          },
          modelRelay: {
            setConfig: async () => {
              calls.push('setConfig')
            },
            primaryChanged: () => {
              calls.push('primaryChanged')
            }
          }
        }
      }) as unknown as RpcContext

    await expect(
      updateBot({ botId: bot.id, updates: { modelRelay: null } }, makeCtx(true))
    ).rejects.toThrow('Only the bot owner can change model relay.')
    expect(calls).toEqual([])

    await updateBot({ botId: bot.id, updates: { agent: 'codex' } }, makeCtx(false))
    expect(calls).toEqual([])

    await updateBot(
      { botId: bot.id, updates: { launch: null, modelRelay: relay() } },
      makeCtx(false)
    )
    expect(calls).toEqual(['setConfig', 'primaryChanged'])
  })
})
