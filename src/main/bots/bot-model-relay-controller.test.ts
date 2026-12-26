import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { makeTestBot } from './core/bot.test-fixture'
import type { BotModelRelay } from '#shared/bots/bot-model-relay'
import type { AgentSessionTurnCompletion } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  BotModelRelayController,
  type BotModelRelayControllerDeps
} from './bot-model-relay-controller'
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
        launch: { model: 'opus', options: { effort: 'medium' } }
      }
    ],
    ...overrides
  }
}

type FakeCompletion = Pick<
  AgentSessionTurnCompletion,
  'sessionId' | 'turnId' | 'outcome' | 'completedAt' | 'awaitingUser'
> & { failure?: unknown }

type FakeRecord = {
  provider: string
  options: Record<string, string>
  location: { workspaceId: string }
  lease: { runtimeFence: number }
}

async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) {
        throw new Error('waiting for relay condition')
      }
    },
    { timeout: timeoutMs, interval: 1 }
  )
}

function createHarness(
  options: {
    bot?: Partial<Bot>
    modelRelay?: BotModelRelay | null
    host?: boolean
    networkReachable?: () => Promise<boolean>
  } = {}
) {
  const clock = { now: NOW }
  const bot =
    options.modelRelay === null
      ? makeTestBot({
          agent: 'codex',
          launch: { model: 'gpt-6' },
          ...options.bot
        })
      : makeTestBot({
          agent: 'codex',
          launch: { model: 'gpt-6' },
          modelRelay: options.modelRelay ?? relay(),
          ...options.bot
        })
  const bots: Bot[] = [bot]
  const store = new BotModelRelayStore(memoryIo(), () => clock.now)
  const records = new Map<string, FakeRecord>()
  const journalItems = new Map<
    string,
    { body: { kind: string; role?: string; blocks?: unknown } }
  >()
  const sends: {
    caller: unknown
    params: {
      envelope: { sessionId: string; clientOperationId: string }
      body: unknown
      targetSelection?: { agent: string; options?: Record<string, string>; source?: string }
      failedTurnContinuationOfTurnItemId?: string
    }
  }[] = []
  const audits: { sessionId: string; id: string; body: { text?: string; tone?: string } }[] = []
  const notices: { botId: string; failures: readonly { slot: number; reason: string }[] }[] = []
  const subscribers = new Map<
    string,
    { emit: (event: unknown) => void; onObserved?: (id: string, running: boolean) => void }
  >()
  const work = new Map<string, boolean>()
  let sendRefusals = 0
  const addRecord = (
    sessionId: string,
    provider: string,
    recordOptions: Record<string, string>
  ): void => {
    records.set(sessionId, {
      provider,
      options: recordOptions,
      location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) },
      lease: { runtimeFence: 1 }
    })
  }
  const host = {
    deps: { store: { getRecord: (id: string) => records.get(id) ?? null } },
    subscribeTurnCompletions: (sub: { id: string; emit: (event: unknown) => void }) => {
      subscribers.set(sub.id, sub)
      return () => subscribers.delete(sub.id)
    },
    journalReads: async (sessionId: string) => ({
      item: async (itemId: string) => journalItems.get(`${sessionId}:${itemId}`) ?? null,
      namedTurn: async (turnId: string) => ({
        scope: { kind: 'turn' as const, turnItemId: `orca:${turnId}` },
        removed: false
      })
    }),
    send: async (
      caller: unknown,
      params: {
        envelope: { sessionId: string; clientOperationId: string }
        body: unknown
        targetSelection?: { agent: string; options?: Record<string, string>; source?: string }
        failedTurnContinuationOfTurnItemId?: string
      }
    ) => {
      sends.push({ caller, params })
      if (sendRefusals > 0) {
        sendRefusals -= 1
        return {
          ok: false,
          refusal: { code: 'agent_session_operation_invalid', message: 'refused' }
        }
      }
      const current = records.get(params.envelope.sessionId)
      if (current && params.targetSelection) {
        records.set(params.envelope.sessionId, {
          ...current,
          provider: params.targetSelection.agent,
          options: params.targetSelection.options ?? {}
        })
      }
      return { ok: true, value: {} }
    },
    conversation: async (sessionId: string) => ({
      journal: {
        appendItem: async (
          identity: { clientMessageId: string },
          body: { text?: string; tone?: string }
        ) => {
          audits.push({ sessionId, id: identity.clientMessageId, body })
        }
      }
    }),
    currentWork: async (sessionId: string) =>
      work.get(sessionId) === undefined
        ? null
        : {
            working: () => work.get(sessionId) === true,
            activeTurn: () => (work.get(sessionId) ? { turnId: 'active' } : null)
          }
  }
  const deps: BotModelRelayControllerDeps = {
    bots: () => bots,
    store,
    ...(options.host === false
      ? {}
      : {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the minimal fake implements every host member the controller calls.
          host: () => host as unknown as StructuredAgentSessionHost,
          watchHost: () => () => {}
        }),
    notifyOwner: (notifiedBot, failures) =>
      notices.push({
        botId: notifiedBot.id,
        failures: failures.map((entry) => ({ slot: entry.slot, reason: entry.reason }))
      }),
    onStateChanged: () => {},
    onActiveSlotChanged: () => {},
    ...(options.networkReachable
      ? { networkReachable: options.networkReachable, networkPollMs: 1 }
      : {}),
    now: () => clock.now,
    tickMs: 60 * 60_000,
    log: () => {}
  }
  const controller = new BotModelRelayController(deps)
  controller.start()
  const emit = (completion: FakeCompletion): void => {
    for (const subscriber of subscribers.values()) {
      subscriber.emit({
        type: 'completion',
        completion: {
          scope: {
            workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
            executionHostId: 'local'
          },
          ...completion
        }
      })
    }
  }
  const failure = (sessionId: string, turnId: string, fact: unknown, at = clock.now): void =>
    emit({
      sessionId,
      turnId,
      outcome: 'failure',
      completedAt: at,
      ...(fact ? { failure: fact } : {})
    })
  const success = (sessionId: string, turnId: string, at = clock.now): void =>
    emit({ sessionId, turnId, outcome: 'success', completedAt: at })
  return {
    clock,
    bot,
    bots,
    store,
    controller,
    records,
    sends,
    audits,
    notices,
    work,
    observe: (sessionId: string, running: boolean): void =>
      subscribers.forEach((subscriber) => subscriber.onObserved?.(sessionId, running)),
    addRecord,
    emit,
    failure,
    success,
    refuseSends: (count: number) => {
      sendRefusals += count
    },
    journalItem: (
      sessionId: string,
      itemId: string,
      body: { kind: string; role?: string; blocks?: unknown }
    ) => {
      journalItems.set(`${sessionId}:${itemId}`, { body })
    }
  }
}

describe('BotModelRelayController', () => {
  it('switches to the next engine in the same session with a continuation and an audit row', async () => {
    const h = createHarness()
    try {
      h.addRecord('s1', 'codex', { model: 'gpt-6' })
      h.failure('s1', 't1', { kind: 'usageLimitReached', usageLimit: { resetsAt: NOW + 5_000 } })
      await until(() => h.sends.length === 1)
      const sent = h.sends[0]!
      expect(sent.caller).toEqual({ callerKey: 'trusted-local:model-relay' })
      expect(sent.params.targetSelection).toMatchObject({
        agent: 'antigravity',
        options: { model: 'gemini-pro', effort: 'high' },
        source: 'model-relay'
      })
      expect(sent.params.failedTurnContinuationOfTurnItemId).toBe('orca:t1')
      expect(sent.params.envelope.clientOperationId).toMatch(/^\d{13}-[0-9a-f]{32}$/)
      expect(JSON.stringify(sent.params.body)).toContain('Continue the current task')

      const state = h.store.get(h.bot.id)
      expect(state.activeSlot).toBe(2)
      expect(state.cooldowns?.['1']).toMatchObject({ reason: 'usage_limit' })
      expect(state.switchback).toMatchObject({ sourceSlot: 2, sessions: ['s1'] })
      expect(state.history[0]).toMatchObject({
        from: 1,
        to: 2,
        reason: 'usage_limit',
        actor: 'auto'
      })
      expect(h.audits.some((entry) => entry.body.text?.includes('Model 2'))).toBe(true)
      expect(h.records.get('s1')?.provider).toBe('antigravity')
      expect(h.controller.nextSendForTurn('s1', 't1')).toBeDefined()
      expect(h.controller.nextSendForTurn('s1', 'orca:t1')).toBeDefined()
      expect(h.controller.isTurnDeferred('s1', 'orca:t1')).toBe(true)
      h.failure('s1', 't1', { kind: 'usageLimitReached', usageLimit: { resetsAt: NOW + 5_000 } })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(h.sends).toHaveLength(1)
    } finally {
      h.controller.dispose()
    }
  })

  it('skips disabled or missing slots', async () => {
    const h = createHarness({
      modelRelay: relay({
        backups: [
          { slot: 2, enabled: false, agent: 'antigravity', launch: { model: 'gemini-pro' } },
          { slot: 3, enabled: true, agent: 'claude', launch: { model: 'opus' } }
        ]
      })
    })
    try {
      h.addRecord('s1', 'codex', { model: 'gpt-6' })
      h.failure('s1', 't1', { kind: 'providerUnavailable' })
      await until(() => h.sends.length === 1)
      expect(h.sends[0]!.params.targetSelection?.agent).toBe('claude')
      expect(h.store.get(h.bot.id).activeSlot).toBe(3)
    } finally {
      h.controller.dispose()
    }
  })

  it('stops after all slots fail, notifies the owner once, and resumes on confirmed retry', async () => {
    const h = createHarness()
    try {
      h.addRecord('s1', 'codex', { model: 'gpt-6' })
      h.failure('s1', 't1', { kind: 'usageLimitReached' })
      await until(() => h.sends.length === 1)
      h.journalItem('s1', 't2', { kind: 'turn' })
      h.failure('s1', 't2', { kind: 'providerUnavailable' })
      await until(() => h.sends.length === 2)
      expect(h.sends[1]!.params.targetSelection?.agent).toBe('claude')
      h.failure('s1', 't3', { kind: 'providerExited' })
      await until(() => h.store.get(h.bot.id).halted !== undefined)
      const state = h.store.get(h.bot.id)
      expect(state.halted?.failures.map((entry) => entry.slot)).toEqual([1, 2, 3])
      expect(state.halted?.sessionId).toBe('s1')
      expect(state.halted?.turnId).toBe('t3')
      expect(h.notices).toHaveLength(1)
      expect(h.audits.some((entry) => entry.body.tone === 'warning')).toBe(true)
      expect(h.controller.claimForTurn('s1', 't3')?.state).toBe('halted')
      expect(h.controller.claimForTurn('s1', 'orca:t3')?.state).toBe('halted')

      const retried = await h.controller.switchSlot(h.bot.id, 1)
      expect(retried.state.activeSlot).toBe(1)
      expect(retried.state.halted).toBeUndefined()
      expect(h.sends).toHaveLength(3)
      expect(h.sends[2]!.params.targetSelection).toMatchObject({
        agent: 'codex',
        source: 'model-relay'
      })
      expect(h.sends[2]!.params.failedTurnContinuationOfTurnItemId).toBe('orca:t3')
    } finally {
      h.controller.dispose()
    }
  })

  it('falls through to the next slot when a target send is refused', async () => {
    const h = createHarness()
    try {
      h.addRecord('s1', 'codex', { model: 'gpt-6' })
      h.refuseSends(1)
      h.failure('s1', 't1', { kind: 'usageLimitReached' })
      await until(() => h.sends.length === 2)
      expect(h.sends[0]!.params.targetSelection?.agent).toBe('antigravity')
      expect(h.sends[1]!.params.targetSelection?.agent).toBe('claude')
      const state = h.store.get(h.bot.id)
      expect(state.activeSlot).toBe(3)
      expect(state.cooldowns?.['2']?.reason).toBe('switch_failed')
    } finally {
      h.controller.dispose()
    }
  })

  it('never relays user stops, ordinary failures or turns waiting on a person', async () => {
    const h = createHarness()
    try {
      h.addRecord('s1', 'codex', { model: 'gpt-6' })
      h.failure('s1', 't1', {
        kind: 'providerResponseFailed',
        detail: { text: 'ordinary API error' }
      })
      h.failure('s1', 't2', { kind: 'cancelled' })
      h.emit({
        sessionId: 's1',
        turnId: 't3',
        outcome: 'failure',
        completedAt: NOW,
        awaitingUser: true,
        failure: { kind: 'usageLimitReached' }
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(h.sends).toHaveLength(0)
      expect(h.store.get(h.bot.id).activeSlot).toBe(1)
      expect(h.store.get(h.bot.id).halted).toBeUndefined()
    } finally {
      h.controller.dispose()
    }
  })

  it.each(['codex', 'claude', 'antigravity'] as const)(
    'relays an announced %s usage limit or sign-out, which account switching has already let go',
    async (agent) => {
      for (const fact of [{ kind: 'usageLimitReached' }, { kind: 'notSignedIn' }]) {
        const h = createHarness({
          bot: { agent, launch: { model: 'primary' } },
          modelRelay: relay({
            backups: [{ slot: 2, enabled: true, agent: 'pi', launch: { model: 'qwen' } }]
          })
        })
        try {
          h.addRecord('s1', agent, { model: 'primary' })
          h.failure('s1', 't1', fact)
          await until(() => h.sends.length === 1)
          expect(h.sends[0]!.params.targetSelection?.agent).toBe('pi')
        } finally {
          h.controller.dispose()
        }
      }
    }
  )

  describe('network outage', () => {
    const unreachable = {
      kind: 'antigravityAuthUnreachable',
      detail: { text: 'dial tcp 108.177.97.95:443: connectex: A connection attempt failed' }
    }

    it('keeps the model while offline and retries on it once the network is back', async () => {
      let online = false
      const h = createHarness({ networkReachable: async () => online })
      try {
        h.addRecord('s1', 'codex', { model: 'gpt-6' })
        h.failure('s1', 't1', unreachable)
        await until(() => h.audits.length === 1)
        expect(h.audits[0]!.body.text).toContain('network is down')
        expect(h.sends).toHaveLength(0)
        expect(h.controller.isTurnDeferred('s1', 't1')).toBe(true)
        expect(await h.controller.turnTakenOver('s1', ['t1'])).toBe(true)
        online = true
        await until(() => h.controller.nextSendForTurn('s1', 't1') !== undefined)
        expect(h.sends).toHaveLength(1)
        expect(h.sends[0]!.params.targetSelection?.agent).toBe('codex')
        const state = h.store.get(h.bot.id)
        expect(state.activeSlot).toBe(1)
        expect(state.cooldowns).toEqual({})
        expect(state.history).toEqual([])
        expect(h.notices).toHaveLength(0)
      } finally {
        h.controller.dispose()
      }
    })

    it('retries a lost connection once on the same model, then switches', async () => {
      const h = createHarness({ networkReachable: async () => true })
      try {
        h.addRecord('s1', 'codex', { model: 'gpt-6' })
        h.failure('s1', 't1', unreachable)
        await until(() => h.controller.nextSendForTurn('s1', 't1') !== undefined)
        expect(h.sends[0]!.params.targetSelection?.agent).toBe('codex')
        h.failure('s1', 't2', unreachable)
        await until(() => h.sends.length === 2)
        expect(h.sends[1]!.params.targetSelection?.agent).toBe('antigravity')
        expect(h.store.get(h.bot.id).activeSlot).toBe(2)
      } finally {
        h.controller.dispose()
      }
    })

    it('switches at once for a usage limit or an outage of one provider', async () => {
      for (const fact of [{ kind: 'usageLimitReached' }, { kind: 'providerUnavailable' }]) {
        const h = createHarness({ networkReachable: async () => true })
        try {
          h.addRecord('s1', 'codex', { model: 'gpt-6' })
          h.failure('s1', 't1', fact)
          await until(() => h.sends.length === 1)
          expect(h.sends[0]!.params.targetSelection?.agent).toBe('antigravity')
        } finally {
          h.controller.dispose()
        }
      }
    })

    it('drops the retry when the chat starts another turn or relay is turned off', async () => {
      for (const stop of ['turn', 'relay'] as const) {
        let online = false
        const h = createHarness({ networkReachable: async () => online })
        try {
          h.addRecord('s1', 'codex', { model: 'gpt-6' })
          h.failure('s1', 't1', unreachable)
          await until(() => h.controller.claimForTurn('s1', 't1')?.state === 'waiting')
          if (stop === 'turn') {
            h.observe('s1', true)
          } else {
            h.bot.modelRelay = relay({ enabled: false })
          }
          online = true
          await until(() => h.controller.claimForTurn('s1', 't1')?.state === 'aborted')
          await new Promise((resolve) => setTimeout(resolve, 0))
          expect(h.sends).toHaveLength(0)
        } finally {
          h.controller.dispose()
        }
      }
    })

    it('switches models when the retry itself is refused', async () => {
      const h = createHarness({ networkReachable: async () => true })
      try {
        h.addRecord('s1', 'codex', { model: 'gpt-6' })
        h.refuseSends(1)
        h.failure('s1', 't1', unreachable)
        await until(() => h.sends.length === 2)
        expect(h.sends[1]!.params.targetSelection?.agent).toBe('antigravity')
      } finally {
        h.controller.dispose()
      }
    })
  })

  it('waits for both task completion and primary recovery to switch back (task first)', async () => {
    const h = createHarness()
    try {
      h.addRecord('s1', 'codex', { model: 'gpt-6' })
      h.work.set('s1', true)
      h.failure('s1', 't1', { kind: 'usageLimitReached', usageLimit: { resetsAt: NOW + 100 } })
      await until(() => h.sends.length === 1)
      h.success('s1', 't2', NOW + 50)
      await until(() => h.store.get(h.bot.id).switchback?.completedAt !== undefined)
      await h.controller.tick(NOW + 60)
      expect(h.store.get(h.bot.id).activeSlot).toBe(2)
      h.work.set('s1', false)
      await h.controller.tick(NOW + 120)
      const state = h.store.get(h.bot.id)
      expect(state.activeSlot).toBe(1)
      expect(state.switchback).toBeUndefined()
      expect(state.history[0]).toMatchObject({ from: 2, to: 1, reason: 'switchback' })
      expect(h.audits.some((entry) => entry.body.text?.includes('switched back'))).toBe(true)
    } finally {
      h.controller.dispose()
    }
  })

  it('waits for task completion when primary recovers while the backup is still working', async () => {
    const h = createHarness()
    try {
      h.addRecord('s1', 'codex', { model: 'gpt-6' })
      h.work.set('s1', true)
      h.failure('s1', 't1', { kind: 'usageLimitReached', usageLimit: { resetsAt: NOW + 100 } })
      await until(() => h.sends.length === 1)
      await h.controller.tick(NOW + 200)
      expect(h.store.get(h.bot.id).activeSlot).toBe(2)
      expect(h.store.get(h.bot.id).cooldowns?.['1']).toBeUndefined()
      h.work.set('s1', false)
      h.success('s1', 't2', NOW + 210)
      await until(() => h.store.get(h.bot.id).activeSlot === 1)
      const state = h.store.get(h.bot.id)
      expect(state.switchback).toBeUndefined()
      expect(state.history[0]).toMatchObject({ reason: 'switchback', actor: 'auto' })
    } finally {
      h.controller.dispose()
    }
  })

  it('switches back once every chat rests after recovery, even if the task was stopped', async () => {
    const h = createHarness()
    try {
      h.addRecord('s1', 'codex', { model: 'gpt-6' })
      h.addRecord('home', 'codex', { model: 'gpt-6' })
      h.failure('s1', 't1', { kind: 'usageLimitReached', usageLimit: { resetsAt: NOW + 100 } })
      await until(() => h.sends.length === 1)
      await h.controller.tick(NOW + 90)
      expect(h.store.get(h.bot.id).activeSlot).toBe(2)
      // Recovered, but the turn handed over has not shown as running yet.
      await h.controller.tick(NOW + 150)
      expect(h.store.get(h.bot.id).activeSlot).toBe(2)
      h.observe('s1', true)
      h.work.set('home', true)
      h.observe('home', true)
      h.observe('s1', false)
      await h.controller.tick(NOW + 200)
      expect(h.store.get(h.bot.id).activeSlot).toBe(2)
      // The person stops it: no turn succeeds, but nothing is running any more.
      h.work.set('home', false)
      h.observe('home', false)
      await h.controller.tick(NOW + 210)
      expect(h.store.get(h.bot.id).activeSlot).toBe(1)
    } finally {
      h.controller.dispose()
    }
  })

  it('does not advance the chain twice when another chat fails on the old slot', async () => {
    const h = createHarness()
    try {
      h.addRecord('s1', 'codex', { model: 'gpt-6' })
      h.addRecord('s2', 'codex', { model: 'gpt-6' })
      h.failure('s1', 't1', { kind: 'usageLimitReached' })
      await until(() => h.sends.length === 1)
      h.failure('s2', 't2', { kind: 'providerUnavailable' })
      await until(() => h.sends.length === 2)
      expect(h.store.get(h.bot.id).activeSlot).toBe(2)
      expect(h.sends[1]!.params.targetSelection?.agent).toBe('antigravity')
    } finally {
      h.controller.dispose()
    }
  })

  it('edits backups without switching, switches manually with confirmation, and cleans up on delete', async () => {
    const h = createHarness()
    try {
      const edited = await h.controller.setConfig(
        h.bot.id,
        {
          enabled: true,
          backups: [
            {
              slot: 2,
              enabled: true,
              agent: 'antigravity',
              launch: { model: 'gemini-neon' }
            }
          ]
        },
        h.bot.modelRelay ?? null
      )
      expect(edited.state.activeSlot).toBe(1)
      const switched = await h.controller.switchSlot(h.bot.id, 2)
      expect(switched.state.activeSlot).toBe(2)
      expect(switched.state.manual).toMatchObject({ slot: 2 })
      expect(switched.state.history[0]).toMatchObject({ reason: 'manual', actor: 'user' })
      const back = await h.controller.switchSlot(h.bot.id, 1)
      expect(back.state.activeSlot).toBe(1)

      await h.controller.setConfig(h.bot.id, null, edited.config)
      delete h.bot.modelRelay
      h.controller.forget(h.bot.id)
      expect(h.store.peek(h.bot.id)).toBeUndefined()
      await expect(h.controller.switchSlot(h.bot.id, 2)).rejects.toThrow('relay_slot_unconfigured')
    } finally {
      h.controller.dispose()
    }
  })

  it('reconciles persisted active slots when the host attaches and syncs same-slot confirmation', async () => {
    const io = memoryIo()
    const restoredBot = makeTestBot({
      id: 'bot-restored',
      agent: 'codex',
      launch: { model: 'gpt-6' },
      modelRelay: relay({ enabled: false })
    })
    const untouchedBot = makeTestBot({
      id: 'bot-untouched',
      agent: 'codex',
      launch: { model: 'gpt-6' },
      modelRelay: relay({ enabled: false })
    })
    io.text = JSON.stringify({
      version: 1,
      bots: {
        [restoredBot.id]: {
          botId: restoredBot.id,
          activeSlot: 2,
          since: NOW,
          revision: 3,
          history: []
        }
      }
    })
    const store = new BotModelRelayStore(io, () => NOW)
    const synced: { botId: string; from: number; to: number }[] = []
    let currentHost: StructuredAgentSessionHost | null = null
    const hostListeners = new Set<() => void>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host stub with subscribeTurnCompletions.
    const fakeHost = {
      subscribeTurnCompletions: () => () => {}
    } as unknown as StructuredAgentSessionHost
    const controller = new BotModelRelayController({
      bots: () => [restoredBot, untouchedBot],
      store,
      host: () => currentHost,
      watchHost: (listener) => {
        hostListeners.add(listener)
        return () => {
          hostListeners.delete(listener)
        }
      },
      onActiveSlotChanged: (botId, from, to) => {
        synced.push({ botId, from, to })
      },
      now: () => NOW,
      tickMs: 60 * 60_000,
      log: () => {}
    })
    const notifyHostChanged = () => hostListeners.forEach((listener) => listener())
    try {
      controller.start()
      expect(synced).toEqual([])

      // Host becomes available after startup: persisted activeSlot=2 reconciles once, untouched slot 1 skips.
      currentHost = fakeHost
      notifyHostChanged()
      await until(() => synced.length === 1)
      expect(synced).toEqual([{ botId: restoredBot.id, from: 2, to: 2 }])

      // Re-notifying the same host does not duplicate reconciliation.
      notifyHostChanged()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(synced).toHaveLength(1)

      // Manual confirmation on the already-active slot triggers an idempotent sync pass.
      await controller.switchSlot(restoredBot.id, 2)
      expect(synced).toEqual([
        { botId: restoredBot.id, from: 2, to: 2 },
        { botId: restoredBot.id, from: 2, to: 2 }
      ])
    } finally {
      controller.dispose()
    }
  })

  it('preserves persisted temporary override across startup reconcile and clears it when slots match or user switches back', async () => {
    const io = memoryIo()
    const overriddenBot = makeTestBot({
      id: 'bot-overridden',
      agent: 'codex',
      launch: { model: 'model-primary', options: { effort: 'high' } },
      modelRelay: relay({ enabled: false })
    })
    const normalBot = makeTestBot({
      id: 'bot-normal-relay',
      agent: 'codex',
      launch: { model: 'model-primary', options: { effort: 'high' } },
      modelRelay: relay({ enabled: false })
    })
    io.text = JSON.stringify({
      version: 1,
      bots: {
        [overriddenBot.id]: {
          botId: overriddenBot.id,
          activeSlot: 3,
          since: NOW,
          revision: 5,
          history: [],
          override: {
            agent: 'opencode',
            launch: { model: 'model-temp' },
            sessionId: 'home-overridden',
            at: NOW
          }
        },
        [normalBot.id]: {
          botId: normalBot.id,
          activeSlot: 2,
          since: NOW,
          revision: 2,
          history: []
        }
      }
    })
    const store = new BotModelRelayStore(io, () => NOW)
    const synced: { botId: string; from: number; to: number }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host stub with subscribeTurnCompletions.
    const fakeHost = {
      subscribeTurnCompletions: () => () => {}
    } as unknown as StructuredAgentSessionHost
    const controller = new BotModelRelayController({
      bots: () => [overriddenBot, normalBot],
      store,
      host: () => fakeHost,
      watchHost: () => () => {},
      onActiveSlotChanged: (botId, from, to) => {
        synced.push({ botId, from, to })
      },
      now: () => NOW,
      tickMs: 60 * 60_000,
      log: () => {}
    })
    try {
      controller.start()
      await until(() => synced.length === 1)
      // Normal persisted backup slot reconciles; overridden bot is NOT pulled back to slot 3.
      expect(synced).toEqual([{ botId: normalBot.id, from: 2, to: 2 }])
      expect(controller.readState(overriddenBot.id).override?.launch?.model).toBe('model-temp')

      // Editing slot 2 to match the temporary override aligns activeSlot=2 and clears override.
      const updatedRelay = {
        enabled: false,
        backups: [
          {
            slot: 2 as const,
            enabled: true,
            agent: 'opencode' as const,
            launch: { model: 'model-temp' }
          }
        ]
      }
      overriddenBot.modelRelay = updatedRelay
      await controller.setConfig(overriddenBot.id, updatedRelay, relay({ enabled: false }))
      expect(controller.readState(overriddenBot.id).override).toBeUndefined()
      expect(controller.readState(overriddenBot.id).activeSlot).toBe(2)

      // Creating a new override then clicking slot 1 clears override and syncs slot 1.
      await controller.observeOwnerHomeRun(overriddenBot.id, 'home-overridden', {
        agent: 'claude',
        options: { model: 'claude-sonnet-4-6' }
      })
      expect(controller.readState(overriddenBot.id).override?.agent).toBe('claude')
      await controller.switchSlot(overriddenBot.id, 1)
      expect(controller.readState(overriddenBot.id).override).toBeUndefined()
      expect(controller.readState(overriddenBot.id).activeSlot).toBe(1)
      expect(synced).toContainEqual({ botId: overriddenBot.id, from: 2, to: 1 })
    } finally {
      controller.dispose()
    }
  })
})
