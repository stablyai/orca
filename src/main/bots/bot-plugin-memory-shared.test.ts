import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  unknownBotMemoryChatScope,
  type BotMemoryChatScope
} from '../../shared/bots/bot-memory-chat-scope'
import { withBotPluginMemory } from './bot-plugin-memory'
import {
  SHARED_SCOPE,
  botById,
  connectorMessage,
  createContext,
  memberAsker,
  ownerAsker,
  resetPluginMemoryFixture,
  rowsFor,
  setupService,
  type MemoryTurn
} from './bot-plugin-memory.test-fixture'

afterEach(resetPluginMemoryFixture)

describe('withBotPluginMemory shared chats', () => {
  it('recalls and retains a non-owner connector message whose own text is quoted by connectorAskerPrompt', async () => {
    const memoryTurn = vi.fn<MemoryTurn>(async (phase) => ({
      status: 'handled',
      note: phase === 'beforeTurn' ? 'shared fact' : null
    }))
    setupService(memoryTurn, undefined, { sharedChannelIsolation: true })
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, () => SHARED_SCOPE)
    const message = connectorMessage(memberAsker('Remember the release plan'))
    const prompt = message.blocks[0]?.type === 'text' ? message.blocks[0].text : ''
    const quoted = (message.quoted ?? []).map(([start, end]) => prompt.slice(start, end)).join('\n')
    expect(quoted).toContain('Remember the release plan')

    const plan = await wrapped.plan('s1', message, undefined, 'client-1')
    expect(plan?.text).toContain('Recalled bot memory')
    expect(memoryTurn).toHaveBeenNthCalledWith(
      1,
      'beforeTurn',
      'bot-1',
      'Remember the release plan',
      expect.any(Number),
      SHARED_SCOPE
    )
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'Remember the release plan', message)),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    const afterTurn = memoryTurn.mock.calls.find(([phase]) => phase === 'afterTurn')
    expect(afterTurn?.[2]).toBe('Remember the release plan')
    expect(afterTurn?.[4]).toEqual(SHARED_SCOPE)
  })

  it('excludes thread context, quotes, forwarded text, earlier own messages and notes from shared connector text', async () => {
    const memoryTurn = vi.fn<MemoryTurn>(async () => ({ status: 'handled', note: null }))
    setupService(memoryTurn, undefined, { sharedChannelIsolation: true })
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, () => SHARED_SCOPE)
    const message = connectorMessage(
      memberAsker('Actual request', {
        context: [
          { kind: 'earlier', userId: 'U9', name: 'Other', text: 'THREAD_SECRET' },
          { kind: 'quoted', name: 'Devon', text: 'QUOTED_SECRET' },
          { kind: 'forwarded', text: 'FORWARDED_SECRET' }
        ],
        earlierOwn: { messages: [{ text: 'EARLIER_OWN_SECRET', at: 1 }] }
      }),
      'ORCA_NOTE_SECRET'
    )
    const prompt = message.blocks[0]?.type === 'text' ? message.blocks[0].text : ''
    expect(prompt).toContain('THREAD_SECRET')
    expect(prompt).toContain('QUOTED_SECRET')
    expect(prompt).toContain('FORWARDED_SECRET')
    expect(prompt).toContain('EARLIER_OWN_SECRET')
    expect(prompt).toContain('ORCA_NOTE_SECRET')

    await wrapped.plan('s1', message, undefined, 'client-1')
    expect(memoryTurn).toHaveBeenCalledTimes(1)
    expect(memoryTurn.mock.calls[0]?.[2]).toBe('Actual request')
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'Actual request', message)),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    const afterTurn = memoryTurn.mock.calls.find(([phase]) => phase === 'afterTurn')
    expect(afterTurn?.[2]).toBe('Actual request')
  })

  it("recalls and retains an owner's shared-channel message without quoted context", async () => {
    const ownerScope: BotMemoryChatScope = {
      ...SHARED_SCOPE,
      requesterId: 'owner',
      isOwnerRequester: true
    }
    const memoryTurn = vi.fn<MemoryTurn>(async () => ({ status: 'handled', note: null }))
    setupService(memoryTurn, undefined, { sharedChannelIsolation: true })
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, () => ownerScope)
    const message = connectorMessage(
      ownerAsker('Owner request', {
        context: [{ kind: 'quoted', name: 'Devon', text: 'OWNER_QUOTED_SECRET' }]
      })
    )
    const prompt = message.blocks[0]?.type === 'text' ? message.blocks[0].text : ''
    const quoted = (message.quoted ?? []).map(([start, end]) => prompt.slice(start, end)).join('\n')
    expect(quoted).toContain('OWNER_QUOTED_SECRET')
    expect(quoted).not.toContain('Owner request')

    await wrapped.plan('s1', message, undefined, 'client-1')
    expect(memoryTurn.mock.calls[0]?.[2]).toBe('Owner request')
    expect(memoryTurn.mock.calls[0]?.[4]).toEqual(ownerScope)
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'Owner request', message)),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    const afterTurn = memoryTurn.mock.calls.find(([phase]) => phase === 'afterTurn')
    expect(afterTurn?.[2]).toBe('Owner request')
    expect(afterTurn?.[4]).toEqual(ownerScope)
  })

  it('skips a shared connector message that carries an attachment', async () => {
    const memoryTurn = vi.fn<MemoryTurn>(async () => ({ status: 'handled', note: null }))
    setupService(memoryTurn, undefined, { sharedChannelIsolation: true })
    const { context } = createContext()
    const wrapped = withBotPluginMemory(context, botById, () => SHARED_SCOPE)
    const message = connectorMessage(memberAsker('With an attachment'))
    const withAttachment = {
      ...message,
      blocks: [...message.blocks, { type: 'image-ref' as const, path: '/storage/shot.png' }]
    } satisfies AgentJournalMessageItem
    await wrapped.plan('s1', withAttachment, undefined, 'client-1')
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'With an attachment', withAttachment)),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    expect(memoryTurn).not.toHaveBeenCalled()
  })

  it('binds each shared-thread turn and its retain retries to the current opener speaker', async () => {
    const memoryTurn = vi.fn<MemoryTurn>(async (phase) => ({
      status: 'handled',
      note: phase === 'beforeTurn' ? 'shared fact' : null
    }))
    setupService(memoryTurn, undefined, { sharedChannelIsolation: true })
    const { context } = createContext()
    const scopeFor = vi.fn(
      (_botId: string, _sessionId: string, opener: AgentJournalMessageItem): BotMemoryChatScope => {
        const speaker = opener.asker?.userId
        if (speaker === 'U1') {
          return { ...SHARED_SCOPE, requesterId: 'owner', isOwnerRequester: true }
        }
        return speaker === 'U3' ? { ...SHARED_SCOPE, requesterId: 'U3' } : SHARED_SCOPE
      }
    )
    const wrapped = withBotPluginMemory(context, botById, scopeFor)
    const u2 = connectorMessage(memberAsker('from U2'))
    const owner = connectorMessage(ownerAsker('from owner'))
    const u3 = connectorMessage(memberAsker('from U3', { userId: 'U3', name: 'Zoe' }))
    await wrapped.plan('s1', u2, undefined, 'client-1')
    await wrapped.plan('s1', owner, undefined, 'client-2')
    await wrapped.plan('s1', u3, undefined, 'client-3')
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'from U2', u2)),
      { outcome: 'success' }
    )
    wrapped.turnReplied?.(
      's1',
      'turn-2',
      vi.fn(async () => rowsFor('turn-2', 'client-2', 'from owner', owner)),
      { outcome: 'success' }
    )
    wrapped.turnReplied?.(
      's1',
      'turn-3',
      vi.fn(async () => rowsFor('turn-3', 'client-3', 'from U3', u3)),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    const recalls = memoryTurn.mock.calls.filter(([phase]) => phase === 'beforeTurn')
    expect(recalls.map((call) => [call[2], call[4]?.requesterId])).toEqual([
      ['from U2', 'U2'],
      ['from owner', 'owner'],
      ['from U3', 'U3']
    ])
    const retains = Object.fromEntries(
      memoryTurn.mock.calls
        .filter(([phase]) => phase === 'afterTurn')
        .map((call) => [call[2], call[4]?.requesterId])
    )
    expect(retains).toEqual({ 'from U2': 'U2', 'from owner': 'owner', 'from U3': 'U3' })
    expect(scopeFor).toHaveBeenCalledWith('bot-1', 's1', u2)
    expect(scopeFor).toHaveBeenCalledWith('bot-1', 's1', owner)
    expect(scopeFor).toHaveBeenCalledWith('bot-1', 's1', u3)
  })

  it('keeps the same verified opener scope across retain retries', async () => {
    let afterTurns = 0
    const scopes: (string | undefined)[] = []
    const memoryTurn = vi.fn<MemoryTurn>(async (phase, _botId, _text, _timeoutMs, chatScope) => {
      if (phase === 'afterTurn') {
        afterTurns += 1
        scopes.push(chatScope?.requesterId)
        return afterTurns < 3 ? { status: 'unhandled' } : { status: 'handled', note: null }
      }
      return { status: 'handled', note: null }
    })
    setupService(memoryTurn, undefined, { sharedChannelIsolation: true })
    const { context } = createContext()
    const scopeFor = vi.fn(
      (_botId: string, _sessionId: string, opener: AgentJournalMessageItem): BotMemoryChatScope =>
        opener.asker?.userId === 'U3' ? { ...SHARED_SCOPE, requesterId: 'U3' } : SHARED_SCOPE
    )
    const wrapped = withBotPluginMemory(context, botById, scopeFor)
    const u3 = connectorMessage(memberAsker('from U3', { userId: 'U3', name: 'Zoe' }))
    await wrapped.plan('s1', u3, undefined, 'client-3')
    wrapped.turnReplied?.(
      's1',
      'turn-3',
      vi.fn(async () => rowsFor('turn-3', 'client-3', 'from U3', u3)),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    expect(afterTurns).toBe(3)
    expect(scopes).toEqual(['U3', 'U3', 'U3'])
    expect(
      scopeFor.mock.calls.filter(([, , opener]) => opener === u3).length
    ).toBeGreaterThanOrEqual(3)
  })

  it('stops retain when the current opener no longer verifies after recall', async () => {
    const memoryTurn = vi.fn<MemoryTurn>(async () => ({ status: 'handled', note: null }))
    setupService(memoryTurn, undefined, { sharedChannelIsolation: true })
    const { context } = createContext()
    let scope: BotMemoryChatScope = SHARED_SCOPE
    const wrapped = withBotPluginMemory(context, botById, () => scope)
    const message = connectorMessage(memberAsker('from U2'))
    await wrapped.plan('s1', message, undefined, 'client-1')
    scope = unknownBotMemoryChatScope()
    wrapped.turnReplied?.(
      's1',
      'turn-1',
      vi.fn(async () => rowsFor('turn-1', 'client-1', 'from U2', message)),
      { outcome: 'success' }
    )
    await wrapped.dispose?.()
    expect(memoryTurn.mock.calls.filter(([phase]) => phase === 'afterTurn')).toHaveLength(0)
  })
})
