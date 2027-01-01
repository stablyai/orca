// A request one of the owner's computers hands to a bot on another stays for whom it was asked.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { whoAsked, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { withCarriedAskers } from '../../../../../bots/access/bot-request-askers-of'
import { whomPeopleAreFor } from '../../../../../bots/turns/bot-turn-for'
import type * as RecipientRouting from '../messaging/recipient-routing'
import type { RpcContext } from '../../../core'
import { readPeerMailAskers } from './peer-mail-askers'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { journals, RANGER_THREAD, DOCS_CHAT } from '../messaging/bot-recipient.test-fixture'
import {
  ASKER,
  DOCS_HOME,
  sessionCaller,
  usePairedServerRig
} from './paired-server-rig.test-fixture'
import { DANA_ASKER, DANA_OPENER, runningTurnItems } from './sending-bot-turn.test-fixture'

vi.mock(
  '../../../../orchestration/federation/relay/federation-relay-scheduler',
  async (original) => ({
    ...(await original<object>()),
    federationRelayRetryDelayMs: () => 0
  })
)
vi.mock('../../../../hosts/platform-probe/host-descriptor', async (original) => ({
  ...(await original<object>()),
  getPublishedHostDescriptor: () => ({ installationId: 'install_a' })
}))
vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/hosts/bot-structured-host',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-session',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-mail-hold',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-status-line',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('../messaging/recipient-routing', async (importOriginal) =>
  (await import('../messaging/bot-recipient.test-fixture')).recipientRoutingMock(
    await importOriginal<typeof RecipientRouting>()
  )
)

const OWNER: BotRequestAsker = { kind: 'owner' }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture's asker as Orca records one.
const DANA = DANA_ASKER as BotRequestAsker
const typed = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'ask the other computer' }],
  typedBy: { by: 'host' }
}
const onPhone = { ...typed, typedBy: { by: 'device', deviceId: 'd', own: true } }
const { origin: _origin, asker: _asker, ...words } = DANA_OPENER
const unnamed = { ...words, origin: 'connector' }

describe('a request to a bot on another of the owner’s computers', () => {
  const rig = usePairedServerRig()
  afterEach(() => {
    delete journals[RANGER_THREAD]
    delete journals[DOCS_CHAT]
  })

  /** Whom the work is of, on the other computer too. */
  const asked = (side: typeof rig.computer, id: string) =>
    whomPeopleAreFor(
      whoAsked(JSON.parse(side.db.botRequests.getBotRequest(id)!.record).isFor),
      () => false
    )
  const isFor = (side: typeof rig.computer, id: string) => {
    const record = JSON.parse(side.db.botRequests.getBotRequest(id)!.record)
    return whomPeopleAreFor(record.isFor, () => false)
  }

  // The chat it is asked in, what opened its running turn, and whom the other computer reads it for.
  it.each<[string, BotRequestAsker, unknown, object, object?]>([
    ['the owner', OWNER, typed, OWNER],
    ['the owner in a chat an asker started', DANA, typed, OWNER],
    [
      'the owner on their phone, in a chat an asker started',
      DANA,
      onPhone,
      { userId: 'U_DANA' },
      OWNER
    ],
    ['an asker', OWNER, DANA_OPENER, { userId: 'U_DANA' }],
    ['a message without a sender', OWNER, unnamed, { kind: 'unknown', notOwner: true }, OWNER]
  ])('is for %s, whichever computer asks', async (_who, chat, opener, whom, whose = whom) => {
    rig.server.db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, {
      actsFor: [chat]
    })
    journals[RANGER_THREAD] = runningTurnItems(opener)
    await rig.allowed()
    const sent = await rig.ask()
    await vi.waitFor(() =>
      expect(rig.computer.db.inbox.getUnreadMessages(DOCS_HOME)).toHaveLength(1)
    )
    expect(isFor(rig.computer, sent.message.id)).toMatchObject(whom)
    expect(asked(rig.computer, sent.message.id)).toMatchObject(whose)

    rig.computer.db.botConversationActsFor.recordBotConversationActsFor(DOCS_CHAT, {
      actsFor: [chat]
    })
    journals[DOCS_CHAT] = runningTurnItems(opener)
    const send = ORCHESTRATION_METHODS.find((method) => method.name === 'orchestration.send')!
    await send.handler(
      { from: DOCS_HOME, on: 'Build Box', to: ASKER, subject: 'Review it', type: 'question' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
      { runtime: rig.computer.runtime, orchestrationCaller: sessionCaller(DOCS_HOME) } as RpcContext
    )
    const [back] = rig.server.db.inbox.getUnreadMessages(ASKER)
    expect(isFor(rig.server, back!.id)).toMatchObject(whom)
    expect(asked(rig.server, back!.id)).toMatchObject(whose)
  })

  it('keeps whom it is for with a request whose answer goes back to a thread', async () => {
    vi.spyOn(rig.server.runtime.parts.bots, 'getExternalConversationSeam').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a paired send reads only these two from the seam.
      { replyTarget: () => null, conversationTurn: () => true } as unknown as ReturnType<
        typeof rig.server.runtime.parts.bots.getExternalConversationSeam
      >
    )
    rig.server.db.botConversationActsFor.recordBotConversationActsFor(RANGER_THREAD, {
      actsFor: [OWNER]
    })
    journals[RANGER_THREAD] = runningTurnItems(DANA_OPENER)
    await rig.allowed()
    const sent = await rig.ask()
    expect(isFor(rig.server, sent.message.id)).toMatchObject({ userId: 'U_DANA' })
  })

  it('keeps the linked account of who asked, only for what a team lets them change', async () => {
    const { asker } = DANA_OPENER
    journals[RANGER_THREAD] = runningTurnItems({
      ...DANA_OPENER,
      asker: { ...asker, viaAccount: 'acct-dana' }
    })
    await rig.allowed()
    const { message } = await rig.ask()
    await vi.waitFor(() =>
      expect(rig.computer.db.inbox.getUnreadMessages(DOCS_HOME)).toHaveLength(1)
    )
    const record = JSON.parse(rig.computer.db.botRequests.getBotRequest(message.id)!.record)
    for (const people of [record.askers, record.isFor]) {
      expect(people).toContainEqual(expect.objectContaining({ sharedAccount: 'acct-dana' }))
      expect(JSON.stringify(people)).not.toContain('viaAccount')
    }
  })

  it('counts whom it is for though the other computer’s message names no askers', () => {
    const turn = { askers: [OWNER], askedBy: [OWNER] }
    expect(
      withCarriedAskers<Parameters<typeof withCarriedAskers>[0]>(turn, [], [DANA]).isFor
    ).toEqual({
      people: [OWNER, DANA],
      asked: []
    })
    expect(withCarriedAskers(turn)).toBe(turn)
  })
})

it('keeps that another assistant passed a request on, also when it can’t read how', () => {
  const passedOn = { ...DANA, relayed: true }
  expect(readPeerMailAskers([passedOn, OWNER], true)).toEqual([
    expect.objectContaining(passedOn),
    OWNER
  ])
  expect(readPeerMailAskers([{ ...DANA, relayed: 'twice' }], true)).toMatchObject([passedOn])
  expect(readPeerMailAskers([DANA], true)[0]).not.toHaveProperty('relayed')
})

it('takes no linked account from a teammate’s computer', () => {
  for (const mark of ['viaAccount', 'sharedAccount']) {
    const linked = { ...DANA, [mark]: 'acct-dana' }
    expect(readPeerMailAskers([linked], false)).toEqual([DANA])
    expect(readPeerMailAskers([linked], true)).toEqual([{ ...DANA, sharedAccount: 'acct-dana' }])
  }
})
