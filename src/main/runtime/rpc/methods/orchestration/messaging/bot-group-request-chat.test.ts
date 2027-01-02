import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import { botRequestRecord } from './bot-request-record'
import type * as BotGroupRuntime from '../../../../../bots/groups/bot-group-runtime'
import type * as BotsChatReach from '../../bots/chats/chat-reach'
import {
  caller,
  DOCS_CHAT,
  RANGER_CHAT,
  RANGER_THREAD,
  failureHeldChats,
  journals,
  message,
  sessionsOf,
  setupBotMail
} from './bot-recipient.test-fixture'

const RANGER_A1 = 'bot-group-member-ranger-a1'

const peerScope = vi.hoisted(() => vi.fn())
// Each member session's seat; none for a session outside every room.
const seats = vi.hoisted((): Record<string, string> => ({}))
// Runs after each seat lookup, so a test can take the seat away mid-send.
const afterSeatRead = vi.hoisted(() => ({ run: (): void => {} }))
vi.mock('../../../../../bots/groups/bot-group-runtime', async (original) => {
  const actual = await original<typeof BotGroupRuntime>()
  return {
    ...actual,
    runtimeBotGroups: () => ({
      peerScope,
      assertPeerScope: () => {},
      noteMailed: () => {},
      store: {
        memberOf: (sessionId: string) => {
          const botId = seats[sessionId]
          afterSeatRead.run()
          return botId ? { member: { botId, sessionId } } : null
        }
      }
    })
  }
})
// Every item's chat still takes mail.
vi.mock('../../bots/chats/chat-reach', async (original) => ({
  ...(await original<typeof BotsChatReach>()),
  botChatTakingMail: async (_runtime: unknown, _bot: unknown, id: string) => ({
    title: null,
    sessionId: id
  })
}))
vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/hosts/bot-structured-host',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

// #46205: a bot speaks in its own room seat from its other chats; no one else reaches that seat.
describe('mail to a room member from outside the room', () => {
  const harness = createOrchestrationRpcHarness()
  const fixtureSessions = { ranger: sessionsOf.ranger!, docs: sessionsOf.docs! }
  let mail: ReturnType<typeof setupBotMail>

  beforeEach(() => {
    mail = setupBotMail(harness)
    sessionsOf.ranger = [...fixtureSessions.ranger, RANGER_A1]
    seats[RANGER_A1] = 'ranger'
    peerScope.mockReset()
  })
  afterEach(() => {
    Object.assign(sessionsOf, fixtureSessions)
    delete seats[RANGER_A1]
    afterSeatRead.run = () => {}
    vi.restoreAllMocks()
    harness.cleanup()
  })

  const toSeat = (from: string) =>
    mail.send(from, { type: 'handoff', body: 'b', to: 'bot:Ranger', chat: RANGER_A1 })
  const requests = () => mail.db.db.prepare('SELECT record FROM bot_requests').all()

  it.each([
    ["another bot's chat", DOCS_CHAT, /accept peer requests only from current members/],
    ['a session of no bot', 'not-a-bot-session', /accept peer requests only from current members/]
  ])('is refused from %s, storing nothing', async (_, from, refusal) => {
    await expect(toSeat(from)).rejects.toThrow(refusal)
    expect(requests()).toEqual([])
    expect(mail.runtime.parts.mail.notifyMessageArrived).not.toHaveBeenCalled()
  })

  const shareRanger = () => {
    mail.bots[0]!.shares = [
      {
        kind: 'account',
        shareId: 'share-alice',
        accountId: 'acct-alice',
        name: 'Alice',
        email: 'alice@example.com',
        addedAt: 1,
        acceptedAt: 2
      }
    ]
  }
  const giveThreadToTeammate = () =>
    mail.db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, {
      actsFor: [
        {
          kind: 'person',
          source: 'orca',
          userId: 'acct-alice',
          name: 'Alice',
          workspaceId: null,
          role: 'member'
        }
      ]
    })

  it("is refused from a teammate's chat of the same shared bot", async () => {
    shareRanger()
    giveThreadToTeammate()
    await expect(toSeat(RANGER_THREAD)).rejects.toThrow(/own chats with its owner/)
    expect(requests()).toEqual([])
  })

  const fromSeat = (chat: string, type = 'question', to = 'bot:Ranger') =>
    mail.sent(RANGER_A1, { type, body: 'Check this', to, chat })
  const ownScope = () => {
    const member = { botId: 'ranger', sessionId: RANGER_A1 }
    return {
      group: { id: 'group-1' },
      source: member,
      target: member,
      rootRequestId: 'root',
      rootSequence: 1,
      operationId: 'op-1',
      originalHumanInstruction: 'Original room instruction'
    }
  }
  it('refuses a direct Home address without --chat, storing nothing', async () => {
    peerScope.mockResolvedValue(ownScope())
    journals[RANGER_A1] = [message('ask')]
    await expect(
      mail.send(RANGER_A1, { to: `orca_session_id:${RANGER_CHAT}`, type: 'question' })
    ).rejects.toThrow(/own bot's chats with its owner/)
    expect(requests()).toEqual([])
    expect(mail.db.db.prepare('SELECT id FROM messages').all()).toEqual([])
  })

  it.each(['send', 'reply'])(
    'refuses a Slack member chat on %s even without a linked account',
    async (action) => {
      peerScope.mockResolvedValue(ownScope())
      journals[RANGER_A1] = [message('ask')]
      mail.db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, {
        actsFor: [
          { kind: 'person', source: 'slack', userId: 'U_MEMBER', workspaceId: 'T1', role: 'member' }
        ]
      })
      if (action === 'send') {
        await expect(fromSeat(RANGER_THREAD)).rejects.toThrow(/own bot's chats with its owner/)
        expect(requests()).toEqual([])
        return
      }
      const { message: sent } = await fromSeat(RANGER_CHAT)
      await expect(
        mail.reply(RANGER_THREAD, { id: sent.id, body: 'Not mine' })
      ).rejects.toMatchObject({
        code: 'bot_reply_not_yours'
      })
      expect(mail.db.db.prepare('SELECT id FROM messages WHERE reply_to = ?').all(sent.id)).toEqual(
        []
      )
      const answer = await mail.reply(RANGER_CHAT, { id: sent.id, body: 'Ready' })
      expect(answer).toMatchObject({ message: { to_handle: `orca_session_id:${RANGER_A1}` } })
    }
  )

  it.each(['question', 'handoff'])(
    'sends a %s to the named owner chat, not the seat',
    async (type) => {
      peerScope.mockResolvedValueOnce(ownScope())
      journals[RANGER_A1] = [message('ask')]
      const { message: sent } = await fromSeat(RANGER_CHAT, type)
      expect(mail.db.inbox.getMessageById(sent.id)?.to_handle).toBe(
        `orca_session_id:${RANGER_CHAT}`
      )
      expect(botRequestRecord(mail.db, sent.id)).toMatchObject({
        fromBotId: 'ranger',
        toBotId: 'ranger',
        purpose: type,
        cardless: true,
        askedInRoom: {
          id: 'group-1',
          rootRequestId: 'root',
          rootSequence: 1,
          sourceSessionId: RANGER_A1,
          targetSessionId: RANGER_A1
        }
      })
      journals[RANGER_CHAT] = [
        message('home-turn', {
          from: {
            sessionId: RANGER_A1,
            orchestration: { message: 'mail-notice', messages: [{ messageId: sent.id }] }
          }
        })
      ]
      const child = await mail.sent(RANGER_CHAT, {
        to: 'bot:Docs',
        type: 'question',
        body: 'Can you check?'
      })
      expect(botRequestRecord(mail.db, child.message.id)).toMatchObject({
        answersRequest: sent.id,
        toBotId: 'docs'
      })
      await mail.reply(DOCS_CHAT, { id: child.message.id, body: 'Checked' })
      const answer = await mail.reply(RANGER_CHAT, { id: sent.id, body: 'Ready' })
      expect(answer).toMatchObject({ message: { to_handle: `orca_session_id:${RANGER_A1}` } })
      expect(mail.db.inbox.getMessageById(sent.id)?.read).toBe(1)
    }
  )

  it('only owner chats can reply to a request from a room seat', async () => {
    shareRanger()
    giveThreadToTeammate()
    peerScope.mockResolvedValueOnce(ownScope())
    journals[RANGER_A1] = [message('ask')]
    const { message: sent } = await fromSeat(RANGER_CHAT)
    const seat = `orca_session_id:${RANGER_A1}`

    await expect(
      mail.reply(RANGER_THREAD, { id: sent.id, body: 'Not mine' })
    ).rejects.toMatchObject({
      code: 'bot_reply_not_yours'
    })
    expect(mail.db.db.prepare('SELECT id FROM messages WHERE reply_to = ?').all(sent.id)).toEqual(
      []
    )
    const arrived = vi.mocked(mail.runtime.parts.mail.notifyMessageArrived)
    expect(arrived.mock.calls.some(([to]) => to === seat)).toBe(false)

    const answer = await mail.reply(RANGER_CHAT, { id: sent.id, body: 'Ready' })
    expect(answer).toMatchObject({ message: { to_handle: seat } })
  })

  it('refuses a teammate chat and rechecks ownership after the room turn is read', async () => {
    shareRanger()
    peerScope
      .mockImplementationOnce(() => {
        giveThreadToTeammate()
        return ownScope()
      })
      .mockResolvedValueOnce(ownScope())
    await expect(fromSeat(RANGER_THREAD)).rejects.toThrow(/no longer your own owner chat/)
    expect(requests()).toEqual([])
    await expect(fromSeat(RANGER_THREAD)).rejects.toThrow(/own bot's chats with its owner/)
    expect(requests()).toEqual([])
  })

  it('leaves no mail for a new chat, another seat, a peer’s Home or a paired sender', async () => {
    const other = 'bot-group-member-ranger-b1'
    sessionsOf.ranger!.push(other)
    peerScope.mockResolvedValue(ownScope())
    await expect(fromSeat('new')).rejects.toThrow(/--chat new/)
    await expect(fromSeat(other)).rejects.toThrow(/own bot's chats with its owner/)
    await expect(fromSeat(DOCS_CHAT, 'question', 'bot:Docs')).rejects.toThrow(
      /own bot's chats with its owner/
    )
    await expect(
      harness.call(
        'orchestration.send',
        {
          from: `orca_session_id:${RANGER_A1}`,
          to: 'bot:Ranger',
          chat: RANGER_CHAT,
          subject: 'Check this',
          type: 'question'
        },
        { runtime: mail.runtime, orchestrationCaller: caller(RANGER_A1), pairedDeviceId: 'paired' }
      )
    ).rejects.toThrow()
    expect(requests()).toEqual([])
  })

  it('wakes a working member before it looks up what to tell the sender', async () => {
    const DOCS_A1 = 'bot-group-member-docs-a1'
    seats[DOCS_A1] = 'docs'
    sessionsOf.docs = [...fixtureSessions.docs, DOCS_A1]
    journals[RANGER_A1] = [message('ask')]
    const member = (botId: string, sessionId: string) => ({ botId, sessionId })
    peerScope.mockResolvedValueOnce({
      group: { id: 'group-1' },
      source: member('ranger', RANGER_A1),
      target: member('docs', DOCS_A1),
      rootRequestId: 'root',
      rootSequence: 1,
      originalHumanInstruction: 'ask'
    })
    const arrived = vi.mocked(mail.runtime.parts.mail.notifyMessageArrived)
    const wokenAtRead: number[] = []
    vi.spyOn(failureHeldChats, 'has').mockImplementation(() => {
      wokenAtRead.push(arrived.mock.calls.length)
      return true
    })
    const receipt = await mail.sent(RANGER_A1, { type: 'handoff', body: 'b', to: 'bot:Docs' })
    expect(wokenAtRead).toEqual([1])
    expect(receipt.message.id).toBeTruthy()
    // The room's seat is never named to the sender, only the room.
    expect(receipt.next).not.toContain(DOCS_A1)
  })

  it('names no internal id when a bot asks its own seat that a limit holds', async () => {
    failureHeldChats.add(RANGER_A1)
    const receipt = await mail.sent(RANGER_CHAT, {
      type: 'handoff',
      body: 'b',
      to: 'bot:Ranger',
      chat: RANGER_A1
    })
    expect(receipt.next).toContain('usage limit')
    expect(receipt.next).not.toContain(RANGER_A1)
  })

  it('is refused when the bot leaves the room while the send is being admitted', async () => {
    afterSeatRead.run = () => delete seats[RANGER_A1]
    await expect(toSeat(RANGER_CHAT)).rejects.toThrow(
      'This bot is no longer a member of the group.'
    )
    expect(requests()).toEqual([])
  })
})
