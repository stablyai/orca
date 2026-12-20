import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { TurnEndedRows } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { PluginService } from '../plugins/plugin-service'
import {
  tearDownRuntime,
  type InstalledRuntime
} from '../runtime/agent-session/installation/structured-agent-session-runtime-teardown'
import { setPluginServiceForRpc } from '../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { BotTurnContext } from './bot-turn-context-types'
import { withBotPluginMemory } from './bot-plugin-memory'
import {
  unknownBotMemoryChatScope,
  type BotMemoryChatScope
} from '../../shared/bots/bot-memory-chat-scope'

const PLUGIN_KEY = 'acme.memory'

const PRIVATE_SCOPE: BotMemoryChatScope = {
  chatVisibility: 'private-home',
  isSharedChannel: false,
  requesterId: 'owner',
  isOwnerRequester: true,
  personalMemoryAllowed: true
}
const privateScope = () => PRIVATE_SCOPE
const SHARED_SCOPE: BotMemoryChatScope = {
  chatVisibility: 'shared-channel',
  isSharedChannel: true,
  externalWorkspaceId: 'T1',
  externalChannelId: 'C1',
  requesterId: 'U2',
  isOwnerRequester: false,
  personalMemoryAllowed: false
}
const NON_OWNER_SCOPE: BotMemoryChatScope = {
  chatVisibility: 'non-owner',
  isSharedChannel: false,
  requesterId: 'U2',
  isOwnerRequester: false,
  personalMemoryAllowed: false
}

type MemoryTurn = (
  phase: 'beforeTurn' | 'afterTurn',
  botId: string,
  text: string,
  timeoutMs: number,
  chatScope?: BotMemoryChatScope
) => Promise<{ status: 'unhandled' } | { status: 'handled'; note: string | null }>

function asBotTurnContext(value: object): BotTurnContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the context methods the wrapper calls.
  return value as unknown as BotTurnContext
}

function asBot(value: object): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bot double provides only private-chat fields.
  return value as unknown as Bot
}

function asPluginService(value: object): PluginService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: service double provides only plugin lookup and worker acquisition.
  return value as unknown as PluginService
}

function asConnectorMessage(text: string): AgentJournalMessageItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector message double.
  return {
    kind: 'message',
    role: 'user',
    origin: 'connector',
    asker: { source: 'slack', userId: 'U2', role: 'member' },
    blocks: [{ type: 'text', text }]
  } as unknown as AgentJournalMessageItem
}

function asMessage(text: string): AgentJournalMessageItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host-typed message double.
  return {
    kind: 'message',
    role: 'user',
    typedBy: { by: 'host' },
    blocks: [{ type: 'text', text }]
  } as unknown as AgentJournalMessageItem
}

function rowsFor(
  turnId: string,
  clientMessageId: string,
  text: string,
  message: AgentJournalMessageItem = asMessage(text)
): TurnEndedRows {
  const openerId = agentJournalSubmissionKey(clientMessageId)
  const rows = {
    items: [
      { itemId: openerId, sequence: 1, body: message },
      {
        itemId: `row-${turnId}`,
        sequence: 2,
        body: { kind: 'turn', turnId, state: 'completed', userItemId: openerId }
      }
    ],
    openerIds: new Map()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal journal rows for opener resolution.
  return rows as unknown as TurnEndedRows
}

function setupService(
  memoryTurn: MemoryTurn,
  ensure?: (worker: unknown) => Promise<unknown>,
  manifest: Record<string, unknown> = {}
) {
  const worker = { memoryTurn }
  const plugin = {
    manifest: {
      manifestVersion: 2,
      execution: 'trusted-worker',
      botMemoryProvider: true,
      main: 'main.js',
      ...manifest
    }
  }
  const ensureWorker = vi.fn(() => (ensure ? ensure(worker) : Promise.resolve(worker)))
  const service = {
    findApprovedPlugin: vi.fn((key: string) => (key === PLUGIN_KEY ? plugin : null)),
    eventDelivery: { ensureWorker }
  }
  setPluginServiceForRpc(asPluginService(service))
  return { ensureWorker, worker }
}

function createContext() {
  const planResult = { text: 'host plan', given: () => ({ instructionsRecorded: true }) }
  const plan = vi.fn(async () => planResult)
  const raw = {
    botIdForSession: vi.fn((_sessionId: string): string | undefined => 'bot-1'),
    plan,
    turnEnded: vi.fn(),
    turnReplied: vi.fn(),
    handedOver: vi.fn(),
    dispose: vi.fn()
  }
  return { context: asBotTurnContext(raw), raw, planResult }
}

const botState: {
  id: string
  name: string
  chatSessionId: string
  memoryPlugin: string | undefined
  members: never[]
  shares: never[]
} = {
  id: 'bot-1',
  name: 'Scout',
  chatSessionId: 's1',
  memoryPlugin: PLUGIN_KEY,
  members: [],
  shares: []
}
const bot = asBot(botState)
const botById = (id: string) => (id === 'bot-1' ? bot : undefined)

afterEach(() => {
  setPluginServiceForRpc(null)
  botState.memoryPlugin = PLUGIN_KEY
  vi.restoreAllMocks()
})

describe('withBotPluginMemory', () => {
  it('shares one recall deadline between worker acquisition and the memory turn call', async () => {
    vi.useFakeTimers()
    try {
      let resolveWorker: (worker: unknown) => void = () => {}
      const memoryTurn = vi.fn<MemoryTurn>(async () => ({ status: 'handled', note: 'fact' }))
      const { worker } = setupService(
        memoryTurn,
        () =>
          new Promise((resolve) => {
            resolveWorker = resolve
          })
      )
      const { context } = createContext()
      const wrapped = withBotPluginMemory(context, botById, privateScope)
      const planned = wrapped.plan('s1', asMessage('Remember my cat'), undefined, 'client-1')
      await vi.advanceTimersByTimeAsync(100)
      resolveWorker(worker)
      await vi.advanceTimersByTimeAsync(0)
      const plan = await planned
      expect(memoryTurn).toHaveBeenCalledTimes(1)
      const timeoutMs = memoryTurn.mock.calls[0]![3]
      expect(timeoutMs).toBeGreaterThan(0)
      expect(timeoutMs).toBeLessThanOrEqual(1400)
      expect(memoryTurn.mock.calls[0]![4]).toEqual(PRIVATE_SCOPE)
      expect(plan?.text).toContain('Recalled bot memory')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not dispatch a memory turn after the recall deadline', async () => {
    vi.useFakeTimers()
    try {
      let resolveWorker: (worker: unknown) => void = () => {}
      const memoryTurn = vi.fn<MemoryTurn>(async () => ({ status: 'handled', note: 'fact' }))
      const { worker } = setupService(
        memoryTurn,
        () =>
          new Promise((resolve) => {
            resolveWorker = resolve
          })
      )
      const { context } = createContext()
      const wrapped = withBotPluginMemory(context, botById, privateScope)
      const planned = wrapped.plan('s1', asMessage('Remember my cat'), undefined, 'client-1')
      await vi.advanceTimersByTimeAsync(1600)
      const plan = await planned
      expect(memoryTurn).not.toHaveBeenCalled()
      expect(plan?.text).not.toContain('Recalled bot memory')
      resolveWorker(worker)
      await Promise.resolve()
      expect(memoryTurn).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('rechecks the selected provider after acquiring the retain worker', async () => {
    const memoryTurn = vi.fn<MemoryTurn>(async (phase) => ({
      status: 'handled',
      note: phase === 'beforeTurn' ? null : null
    }))
    let acquisitions = 0
    let releaseRetainWorker: (worker: unknown) => void = () => {}
    let retainWorkerRequested: () => void = () => {}
    const requested = new Promise<void>((resolve) => {
      retainWorkerRequested = resolve
    })
    setupService(memoryTurn, (worker) => {
      acquisitions += 1
      if (acquisitions === 1) {
        return Promise.resolve(worker)
      }
      retainWorkerRequested()
      return new Promise((resolve) => {
        releaseRetainWorker = resolve
      })
    })
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, privateScope)
    await wrapped.plan('s1', asMessage('Remember my cat'), undefined, 'client-1')
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'Remember my cat')),
      {
        outcome: 'success'
      }
    )
    await requested
    botState.memoryPlugin = undefined
    releaseRetainWorker({ memoryTurn })
    await wrapped.dispose?.()
    expect(memoryTurn.mock.calls.filter(([phase]) => phase === 'afterTurn')).toHaveLength(0)
  })

  it('waits for a previous retain before recalling into the next turn', async () => {
    let releaseAfterTurn: () => void = () => {}
    let retainStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      retainStarted = resolve
    })
    const memoryTurn = vi.fn<MemoryTurn>(async (phase) => {
      if (phase === 'afterTurn') {
        retainStarted()
        await new Promise<void>((resolve) => {
          releaseAfterTurn = resolve
        })
        return { status: 'handled', note: null }
      }
      return { status: 'handled', note: 'fact' }
    })
    setupService(memoryTurn)
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, privateScope)
    await wrapped.plan('s1', asMessage('first'), undefined, 'client-1')
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'first')),
      { outcome: 'success' }
    )
    await started
    const next = wrapped.plan('s1', asMessage('second'), undefined, 'client-2')
    expect(memoryTurn.mock.calls.filter(([phase]) => phase === 'beforeTurn')).toHaveLength(1)
    releaseAfterTurn()
    const plan = await next
    expect(memoryTurn.mock.calls.filter(([phase]) => phase === 'beforeTurn')).toHaveLength(2)
    expect(plan?.text).toContain('Recalled bot memory')
    await wrapped.dispose?.()
  })

  it('retries an unhandled worker answer but stops retrying after success', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let afterTurns = 0
    const memoryTurn = vi.fn<MemoryTurn>(async (phase) => {
      if (phase !== 'afterTurn') {
        return { status: 'handled', note: null }
      }
      afterTurns += 1
      return afterTurns < 3 ? { status: 'unhandled' } : { status: 'handled', note: null }
    })
    setupService(memoryTurn)
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, privateScope)
    await wrapped.plan('s1', asMessage('first'), undefined, 'client-1')
    const readItems = vi.fn(async () => rowsFor('turn-1', 'client-1', 'first'))
    wrapped.turnReplied?.('s1', 'turn-1', readItems, { outcome: 'success' })
    await wrapped.dispose?.()
    expect(afterTurns).toBe(3)
    wrapped.turnReplied?.('s1', 'turn-1', readItems, { outcome: 'success' })
    await wrapped.dispose?.()
    expect(afterTurns).toBe(3)
  })

  it('does not retry a timed-out retain whose outcome is unknown', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const timeout = Object.assign(new Error('timed out'), { code: 'timeout' })
    const memoryTurn = vi.fn<MemoryTurn>(async (phase) => {
      if (phase === 'afterTurn') {
        throw timeout
      }
      return { status: 'handled', note: null }
    })
    setupService(memoryTurn)
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, privateScope)
    await wrapped.plan('s1', asMessage('first'), undefined, 'client-1')
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'first')),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    expect(memoryTurn.mock.calls.filter(([phase]) => phase === 'afterTurn')).toHaveLength(1)
  })

  it('does not retry an unavailable retain after the request was dispatched', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const unavailable = Object.assign(new Error('worker exited'), {
      code: 'unavailable',
      dispatched: true
    })
    const memoryTurn = vi.fn<MemoryTurn>(async (phase) => {
      if (phase === 'afterTurn') {
        throw unavailable
      }
      return { status: 'handled', note: null }
    })
    setupService(memoryTurn)
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, privateScope)
    await wrapped.plan('s1', asMessage('first'), undefined, 'client-1')
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'first')),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    expect(memoryTurn.mock.calls.filter(([phase]) => phase === 'afterTurn')).toHaveLength(1)
  })

  it('retries an unavailable retain rejected before dispatch', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let afterTurns = 0
    const unavailable = Object.assign(new Error('worker is not running'), { code: 'unavailable' })
    const memoryTurn = vi.fn<MemoryTurn>(async (phase) => {
      if (phase === 'afterTurn') {
        afterTurns += 1
        if (afterTurns < 3) {
          throw unavailable
        }
      }
      return { status: 'handled', note: null }
    })
    setupService(memoryTurn)
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, privateScope)
    await wrapped.plan('s1', asMessage('first'), undefined, 'client-1')
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'first')),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    expect(afterTurns).toBe(3)
  })

  it('retains each turn by its own opener after a later turn stored another entry', async () => {
    const retainedTexts: string[] = []
    const memoryTurn = vi.fn<MemoryTurn>(async (phase, _botId, text) => {
      if (phase === 'afterTurn') {
        retainedTexts.push(text)
      }
      return { status: 'handled', note: null }
    })
    setupService(memoryTurn)
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, privateScope)
    await wrapped.plan('s1', asMessage('first'), undefined, 'client-1')
    await wrapped.plan('s1', asMessage('second'), undefined, 'client-2')
    wrapped.turnEnded?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'first')),
      undefined,
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    wrapped.turnEnded?.(
      's1',
      'turn-2',
      vi.fn(async () => rowsFor('turn-2', 'client-2', 'second')),
      undefined,
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    expect(retainedTexts).toEqual(['first', 'second'])
  })

  it('waits for pending retains before disposing the wrapped context', async () => {
    let releaseAfterTurn: () => void = () => {}
    let retainStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      retainStarted = resolve
    })
    const memoryTurn = vi.fn<MemoryTurn>(async (phase) => {
      if (phase === 'afterTurn') {
        retainStarted()
        await new Promise<void>((resolve) => {
          releaseAfterTurn = resolve
        })
      }
      return { status: 'handled', note: null }
    })
    setupService(memoryTurn)
    const { context, raw } = createContext()
    const wrapped = withBotPluginMemory(context, botById, privateScope)
    await wrapped.plan('s1', asMessage('first'), undefined, 'client-1')
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'first')),
      { outcome: 'success' }
    )
    await started
    const disposed = wrapped.dispose?.()
    let finished = false
    void disposed?.then(() => {
      finished = true
    })
    await Promise.resolve()
    expect(finished).toBe(false)
    expect(raw.dispose).not.toHaveBeenCalled()
    releaseAfterTurn()
    await disposed
    expect(raw.dispose).toHaveBeenCalledTimes(1)
  })

  it('drains a retain scheduled during shutdown flush before the journal closes', async () => {
    let releaseAfterTurn: () => void = () => {}
    let retainStarted: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      retainStarted = resolve
    })
    const memoryTurn = vi.fn<MemoryTurn>(async (phase) => {
      if (phase === 'afterTurn') {
        retainStarted()
        await new Promise<void>((resolve) => {
          releaseAfterTurn = resolve
        })
      }
      return { status: 'handled', note: null }
    })
    setupService(memoryTurn)
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, privateScope)
    await wrapped.plan('s1', asMessage('first'), undefined, 'client-1')
    const order: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: teardown double provides only the lifecycle steps exercised here.
    const installed = {
      host: {
        deps: {},
        stopDelivery: () => {
          order.push('stopDelivery')
        },
        flushAllStreamedEvents: async () => {
          order.push('flush')
          wrapped.turnReplied?.(
            's1',
            'turn-1',
            vi.fn(async () => rowsFor('turn-1', 'client-1', 'first')),
            { outcome: 'success' }
          )
        },
        drainStatusWrites: async () => {
          order.push('drainStatus')
        }
      },
      adapter: {
        closeAll: async () => {
          order.push('closeAll')
        }
      },
      journalDatabase: {
        close: async () => {
          order.push('journalClose')
        }
      },
      waitForRecovery: async () => {
        order.push('waitForRecovery')
      },
      stopBackgroundWork: async () => {
        order.push('stopBackground')
      },
      finalizeBackgroundWork: async () => {
        order.push('finalizeStart')
        await wrapped.dispose?.()
        order.push('finalizeEnd')
      }
    } as unknown as InstalledRuntime
    const teardown = tearDownRuntime(installed, 'quit')
    await started
    expect(order).toEqual([
      'stopBackground',
      'stopDelivery',
      'waitForRecovery',
      'flush',
      'closeAll',
      'waitForRecovery',
      'drainStatus',
      'finalizeStart'
    ])
    expect(order).not.toContain('journalClose')
    releaseAfterTurn()
    await teardown
    expect(order.at(-2)).toBe('finalizeEnd')
    expect(order.at(-1)).toBe('journalClose')
  })

  it('fails closed when the chat scope resolver throws', async () => {
    const memoryTurn = vi.fn<MemoryTurn>(async () => ({ status: 'handled', note: 'fact' }))
    setupService(memoryTurn, undefined, { sharedChannelIsolation: true })
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, () => {
      throw new Error('link store unavailable')
    })
    const plan = await wrapped.plan(
      's1',
      asConnectorMessage('shared question'),
      undefined,
      'client-1'
    )
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () =>
        rowsFor('turn-1', 'client-1', 'shared question', asConnectorMessage('shared question'))
      ),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    expect(memoryTurn).not.toHaveBeenCalled()
    expect(plan?.text).not.toContain('Recalled bot memory')
  })

  it('skips unknown chats even when the provider declares sharedChannelIsolation', async () => {
    const memoryTurn = vi.fn<MemoryTurn>(async () => ({ status: 'handled', note: 'fact' }))
    setupService(memoryTurn, undefined, { sharedChannelIsolation: true })
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, () => unknownBotMemoryChatScope())
    const plan = await wrapped.plan(
      's1',
      asConnectorMessage('shared question'),
      undefined,
      'client-1'
    )
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () =>
        rowsFor('turn-1', 'client-1', 'shared question', asConnectorMessage('shared question'))
      ),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    expect(memoryTurn).not.toHaveBeenCalled()
    expect(plan?.text).not.toContain('Recalled bot memory')
  })

  it('skips shared-channel and non-owner chats unless the provider declares sharedChannelIsolation', async () => {
    for (const scope of [SHARED_SCOPE, NON_OWNER_SCOPE]) {
      for (const manifest of [{}, { sharedChannelIsolation: false }]) {
        const memoryTurn = vi.fn<MemoryTurn>(async () => ({ status: 'handled', note: 'fact' }))
        setupService(memoryTurn, undefined, manifest)
        const { context } = createContext()
        const wrapped = withBotPluginMemory(context, botById, () => scope)
        const plan = await wrapped.plan(
          's1',
          asConnectorMessage('shared question'),
          undefined,
          'client-1'
        )
        wrapped.turnReplied?.(
          's1',
          'turn-1',
          vi.fn(async () =>
            rowsFor('turn-1', 'client-1', 'shared question', asConnectorMessage('shared question'))
          ),
          { outcome: 'success' }
        )
        await wrapped.dispose?.()
        expect(memoryTurn).not.toHaveBeenCalled()
        expect(plan?.text).not.toContain('Recalled bot memory')
      }
    }
  })

  it.each([SHARED_SCOPE, NON_OWNER_SCOPE])(
    'recalls and retains verified $chatVisibility chats when sharedChannelIsolation is enabled',
    async (scope) => {
      const memoryTurn = vi.fn<MemoryTurn>(async (phase) => ({
        status: 'handled',
        note: phase === 'beforeTurn' ? 'shared fact' : null
      }))
      setupService(memoryTurn, undefined, { sharedChannelIsolation: true })
      const { context } = createContext()
      const wrapped = withBotPluginMemory(context, botById, () => scope)
      const message = asConnectorMessage('shared question')
      const plan = await wrapped.plan('s1', message, undefined, 'client-1')
      expect(plan?.text).toContain('Recalled bot memory')
      expect(memoryTurn).toHaveBeenNthCalledWith(
        1,
        'beforeTurn',
        'bot-1',
        'shared question',
        expect.any(Number),
        scope
      )
      wrapped.turnReplied?.(
        's1',
        'turn-1',
        vi.fn(async () => rowsFor('turn-1', 'client-1', 'shared question', message)),
        { outcome: 'success' }
      )
      await wrapped.dispose?.()
      const afterTurn = memoryTurn.mock.calls.find(([phase]) => phase === 'afterTurn')
      expect(afterTurn?.[2]).toBe('shared question')
      expect(afterTurn?.[4]).toEqual(scope)
    }
  )

  it('keeps private-home recall restricted to host-typed private Home messages', async () => {
    const memoryTurn = vi.fn<MemoryTurn>(async () => ({ status: 'handled', note: 'fact' }))
    setupService(memoryTurn, undefined, { sharedChannelIsolation: true })
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, privateScope)
    const message = asConnectorMessage('connector message in private home')
    const plan = await wrapped.plan('s1', message, undefined, 'client-1')
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () =>
        rowsFor('turn-1', 'client-1', 'connector message in private home', message)
      ),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    expect(memoryTurn).not.toHaveBeenCalled()
    expect(plan?.text).not.toContain('Recalled bot memory')
  })
})
