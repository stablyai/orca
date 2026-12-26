// Whom a bot's turn acts for, by who asks: a request Orca verified as the chat itself reads the turn;
// one it verified as another chat, or verified as none (a paired client, no evidence), says none; the
// host's own delivery of a run's result reads the turn.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OWNER_ACTS_FOR } from '../../../../../shared/bots/access/bot-acts-for'

const { reply, turn, activeTurn } = vi.hoisted(() => ({
  reply: vi.fn(),
  turn: { current: {} as Record<string, unknown> },
  activeTurn: { current: null as { item: { itemId: string } } | null }
}))
// The owner's own turn: only a caller Orca trusts may say so.
vi.mock('../orchestration/messaging/bot-recipient', () => ({
  readBotTurn: async () => {
    if (turn.current.endsTurn) {
      activeTurn.current = null
    }
    return {
      turn: { askers: [...OWNER_ACTS_FOR], ...turn.current },
      conversation: { source: 'telegram', externalId: 'telegram:900001:-100777:topic:42' }
    }
  }
}))
vi.mock('../../../../bots/chats/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId === CHAT ? { id: 'bot-1', name: 'Scout' } : null
}))
vi.mock('../../../../bots/hosts/bot-structured-host', () => ({
  requireStructuredHost: async () => ({
    publishedWork: () => (activeTurn.current ? { activeTurn: activeTurn.current } : undefined)
  })
}))
import { needsOrchestrationCallerResolution } from '../../orchestration/callers/orchestration-session-caller'
import { CONNECTOR_METHODS } from './connector'

const CHAT = '55555555-5555-4555-8555-555555555555'
const OTHER_CHAT = '66666666-6666-4666-8666-666666666666'

const runtime = {
  getOrchestrationDb: () => ({}),
  bots: { enabled: () => true, list: () => [] },
  getExternalConversationSeam: () => ({
    replyTarget: () => ({
      key: { source: 'slack', externalId: 'T1:C1:1712.1:UBOT' },
      turnId: 2,
      place: 'slack:T1:C1:1712.1'
    })
  }),
  getConnectorCloud: () => ({ cloudFeatures: () => new Set<string>(), reply })
}

function context(callerSessionId?: string): unknown {
  return {
    runtime,
    ...(callerSessionId
      ? {
          orchestrationCaller: {
            address: `orca_session_id:${callerSessionId}`,
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: callerSessionId,
            sessionId: callerSessionId,
            workspaceId: 'w'
          }
        }
      : {})
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.reply's handler, called with the params and context it reads.
const replyHandler = CONNECTOR_METHODS.find((method) => method.name === 'connector.reply')!
  .handler as (params: unknown, context: unknown) => Promise<unknown>

async function replySends(callerSessionId?: string): Promise<unknown> {
  reply.mockClear()
  await replyHandler({ sessionId: CHAT, replyId: 'r1', text: 'done' }, context(callerSessionId))
  return reply.mock.calls[0]?.[0]?.turnFor
}

describe('whom a bot turn acts for, by who asks', () => {
  beforeEach(() => {
    reply.mockReset()
    reply.mockResolvedValue({ ok: true, value: {} })
  })

  it('connector.reply reads the turn only for the chat Orca verified as the caller', async () => {
    expect(await replySends(CHAT)).toBe('owner')
    expect(await replySends(OTHER_CHAT)).toBe('none')
    // No verified session: a paired client, or a request with no evidence, is no trusted host.
    expect(await replySends()).toBe('none')
  })

  it('verifies the chat a reaction names, as it does an action’s or a reply’s', () => {
    for (const method of [
      'connector.act',
      'connector.reply',
      'connector.react',
      'connector.turnAsker'
    ]) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads only the method and its evidence.
      const request = {
        id: 'r1',
        method,
        params: { sessionId: CHAT },
        orchestrationCompatibilityEvidence: { agentSessionId: CHAT }
      } as unknown as Parameters<typeof needsOrchestrationCallerResolution>[0]
      expect(needsOrchestrationCallerResolution(request, undefined)).toBe(true)
    }
  })
})

describe('who asked the running turn', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.turnAsker's handler, called with the context it reads.
  const askerHandler = (): ((params: unknown, context: unknown) => Promise<unknown>) =>
    CONNECTOR_METHODS.find((method) => method.name === 'connector.turnAsker')!.handler as never
  const member = (userId: string) => ({
    kind: 'person',
    source: 'telegram',
    userId,
    workspaceId: 'telegram',
    role: 'member',
    placeKind: 'group_message'
  })
  const ask = async (callerSessionId?: string) =>
    askerHandler()(undefined, context(callerSessionId))

  beforeEach(() => {
    activeTurn.current = { item: { itemId: 't1' } }
    turn.current = { turnItemId: 't1', sentBy: [member('700002')] }
  })

  it('answers the chat Orca verified as the caller with every sender of its running turn', async () => {
    turn.current = { turnItemId: 't1', sentBy: [member('700002'), { kind: 'unknown' }] }
    expect(await ask(CHAT)).toMatchObject({
      sessionId: CHAT,
      turnId: 't1',
      askedBy: [member('700002'), { kind: 'unknown' }]
    })
  })

  it('refuses, with no asker, a caller Orca verified as no bot chat or as none', async () => {
    await expect(ask()).rejects.toMatchObject({ code: 'not_a_bot_session' })
    await expect(ask(OTHER_CHAT)).rejects.toMatchObject({ code: 'not_a_bot_session' })
  })

  it('refuses with no running turn, or a turn that changed or ended while it read', async () => {
    activeTurn.current = null
    await expect(ask(CHAT)).rejects.toMatchObject({ code: 'no_running_turn' })
    activeTurn.current = { item: { itemId: 't2' } }
    await expect(ask(CHAT)).rejects.toMatchObject({ code: 'no_running_turn' })
    activeTurn.current = { item: { itemId: 't1' } }
    turn.current = { turnItemId: 't1', sentBy: [member('700002')], endsTurn: true }
    await expect(ask(CHAT)).rejects.toMatchObject({ code: 'no_running_turn' })
  })

  it('refuses a turn no message from anyone opened', async () => {
    turn.current = { turnItemId: 't1', sentBy: [member('700002')], readBack: true }
    await expect(ask(CHAT)).rejects.toMatchObject({ code: 'no_person_asked' })
    turn.current = { turnItemId: 't1' }
    await expect(ask(CHAT)).rejects.toMatchObject({ code: 'no_person_asked' })
  })
})
