import { journalSubmission } from '../../../../../bots/chats/bot-journal-submission.test-fixture'
import { partialRuntimeStore } from '../../../../construction/test-context/runtime-store-partial-fixture'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type * as RecipientRouting from './recipient-routing'
import type * as BotGroupRuntime from '../../../../../bots/groups/bot-group-runtime'
import type * as BotsChatReach from '../../bots/chats/chat-reach'
import {
  DOCS_CHAT,
  DOCS_REQUEST,
  RANGER_CHAT,
  RANGER_THREAD,
  failureHeldChats,
  journals,
  submissions,
  message,
  sessionsOf,
  startBotSession,
  setupBotMail
} from './bot-recipient.test-fixture'

const realGroups = vi.hoisted(() => new WeakSet<object>())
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
    runtimeBotGroups: (runtime: Parameters<typeof actual.runtimeBotGroups>[0]) =>
      realGroups.has(runtime)
        ? actual.runtimeBotGroups(runtime)
        : {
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
          }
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
    peerScope.mockClear()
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

  it('binds concurrent CEO retries to one room and rejects revoked or off-team recipients before delivery', async () => {
    const { runtime, bots, db } = mail
    realGroups.add(runtime)
    bots.push(makeTestBot({ id: 'qa', name: 'QA' }))
    const botTeam = { ceo: 'ranger', members: ['docs', 'qa'] }
    vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue(
      partialRuntimeStore({ getSettings: () => ({ botTeam }) })
    )
    vi.spyOn(runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => {})
    vi.spyOn(runtime.parts.bots.records, 'createGroupHome').mockResolvedValue({
      folder: 'release',
      folderWorkspaceId: 'fw-release'
    })
    vi.spyOn(runtime.parts.bots, 'notifyBotGroupsChanged').mockImplementation(() => {})
    startBotSession
      .mockResolvedValueOnce(RANGER_A1)
      .mockResolvedValueOnce('bot-group-member-docs')
      .mockResolvedValueOnce('bot-group-member-qa')
    const request = (chat = 'team:docs,qa') =>
      mail.send(RANGER_CHAT, { to: 'bot:ranger', type: 'question', chat, body: 'Review the guide' })
    await expect(request()).rejects.toThrow(/direct owner goal/)
    const submitGoal = (id: string) => {
      journals[RANGER_CHAT] = [message(id, { typedBy: { by: 'host' } })]
      submissions.set(RANGER_CHAT, [
        journalSubmission({ clientMessageId: id, providerItemId: id, origin: 'client' })
      ])
    }
    submitGoal('private goal')
    await expect(request('team:docs,outsider')).rejects.toThrow(/team changed/)
    expect(db.botGroups.records.listBotGroups()).toHaveLength(0)
    await Promise.all([request(), request('team:qa,docs')])
    expect(db.botGroups.records.listBotGroups()).toHaveLength(1)
    expect(requests()).toHaveLength(1)
    expect(JSON.stringify(requests())).not.toContain('private goal')
    const answer = async (seat: string, body: string) => {
      const row = db.db
        .prepare('SELECT id FROM messages WHERE to_handle = ? AND type = ?')
        .get(`orca_session_id:${seat}`, 'question')
      if (!row || typeof row !== 'object' || !('id' in row) || typeof row.id !== 'string') {
        throw new Error('No team assignment')
      }
      await mail.reply(seat, { id: row.id, body })
      expect(
        db.db.prepare('SELECT to_handle, body FROM messages WHERE reply_to = ?').get(row.id)
      ).toMatchObject({ to_handle: `orca_session_id:${RANGER_CHAT}`, body })
    }
    await answer(RANGER_A1, 'Combined findings')
    submitGoal('second private goal')
    await request('team:docs')
    await answer(DOCS_REQUEST, 'Direct result')
    expect(db.botGroups.records.listBotGroups()).toHaveLength(1)
    expect(requests()).toHaveLength(2)
    expect(JSON.stringify(requests())).not.toContain('second private goal')
    botTeam.members.pop()
    await expect(request()).rejects.toThrow(/team changed/)
    expect(requests()).toHaveLength(2)
  })
  it.each([
    ["another bot's chat", DOCS_CHAT, /accept peer requests only from current members/],
    ['a session of no bot', 'not-a-bot-session', /accept peer requests only from current members/]
  ])('is refused from %s, storing nothing', async (_, from, refusal) => {
    await expect(toSeat(from)).rejects.toThrow(refusal)
    expect(requests()).toEqual([])
    expect(mail.runtime.parts.mail.notifyMessageArrived).not.toHaveBeenCalled()
  })

  it("is refused from a teammate's chat of the same shared bot", async () => {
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
    await expect(toSeat(RANGER_THREAD)).rejects.toThrow(/own chats with its owner/)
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
