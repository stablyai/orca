import { describe, expect, it, vi } from 'vitest'
import type * as RecipientRouting from '../messaging/recipient-routing'
import type { RpcContext } from '../../../core'
import { settlePairedServerAsksOnRemoval } from '../../../../orchestration/federation/paired-server-asks/paired-server-ask-removal'
import { ORCHESTRATION_REPLY_METHOD } from '../messaging/reply-method'
import { readClientAskOutcome } from '../messaging/client-ask-card'
import {
  ASKER,
  DOCS_HOME,
  sessionCaller,
  usePairedServerRig
} from './paired-server-rig.test-fixture'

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
  '../../../../../bots/bot-session-tabs',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('../messaging/recipient-routing', async (importOriginal) =>
  (await import('../messaging/bot-recipient.test-fixture')).recipientRoutingMock(
    await importOriginal<typeof RecipientRouting>()
  )
)

describe('asks to a paired computer that share a thread', () => {
  const rig = usePairedServerRig()

  async function answer(id: string, body: string): Promise<void> {
    await vi.waitFor(() => expect(rig.computer.db.getMessageById(id)).toBeTruthy())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    await ORCHESTRATION_REPLY_METHOD.handler({ id, body }, {
      runtime: rig.computer.runtime,
      orchestrationCaller: sessionCaller(DOCS_HOME)
    } as RpcContext)
    await vi.waitFor(() => expect(rig.askerMail()).toContain(body))
  }

  const card = (id: string) => readClientAskOutcome(rig.server.db, id)

  it("gives each ask sent into one thread its own computer's reply, and no other mail", async () => {
    await rig.allowed()
    const handoff = await rig.ask({ type: 'handoff', subject: 'Write the guide' })
    await answer(handoff.message.id, 'On it.')
    const thread = { threadId: handoff.message.id }
    const question = await rig.ask({ ...thread, subject: 'Which folder?' })
    await answer(question.message.id, 'docs/')
    const followUp = await rig.ask({ ...thread, type: 'handoff', subject: 'Translate it too' })
    await answer(followUp.message.id, 'Translating.')

    expect(card(handoff.message.id)).toMatchObject({ outcome: 'answered', answer: 'On it.' })
    expect(card(question.message.id)).toMatchObject({ outcome: 'answered', answer: 'docs/' })
    expect(card(followUp.message.id)).toMatchObject({ outcome: 'answered', answer: 'Translating.' })
    expect(
      [handoff, question, followUp].map((sent) => card(sent.message.id).mailIds.length)
    ).toEqual([1, 1, 1])

    // `orchestration reset --tasks` drops handoff records but keeps the mail their cards show.
    rig.server.db.resetTasks()
    expect(card(handoff.message.id).outcome).toBe('answered')

    rig.server.db.insertMessage({ id: 'local', from: 'a', to: 'b', subject: 's', body: 'root' })
    rig.server.db.insertMessage({
      from: 'b',
      to: 'a',
      subject: 's',
      body: 'other',
      threadId: 'local'
    })
    expect(card('local')).toMatchObject({ outcome: null, answer: null, mailIds: [] })
  })

  it('keeps a conversation that goes on past one reply on the ask it is about', async () => {
    await rig.allowed()
    const first = await rig.ask({ type: 'handoff', subject: 'Write the guide' })
    await answer(first.message.id, 'Guide written.')

    /** The asker replies to one mail it got, and the other agent answers that reply. */
    async function goOn(from: string, reply: string, result: string): Promise<void> {
      const mail = rig.server.db.getAllMessagesForHandle(ASKER).find((row) => row.body === from)!
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
      const receipt = (await ORCHESTRATION_REPLY_METHOD.handler({ id: mail.id, body: reply }, {
        runtime: rig.server.runtime,
        orchestrationCaller: sessionCaller(ASKER)
      } as RpcContext)) as { message: { id: string } }
      await answer(receipt.message.id, result)
    }

    const thread = { threadId: first.message.id }
    const question = await rig.ask({ ...thread, subject: 'Translate it?' })
    await answer(question.message.id, 'Which language?')
    await goOn('Which language?', 'Spanish', 'Which dialect?')
    await goOn('Which dialect?', 'Any', 'Spanish is done.')
    const followUp = await rig.ask({ ...thread, type: 'handoff', subject: 'Publish it' })
    await answer(followUp.message.id, 'Where to?')
    await goOn('Where to?', 'The site', 'Now, or tomorrow?')
    await goOn('Now, or tomorrow?', 'Now', 'Published.')

    expect(card(first.message.id)).toMatchObject({
      answer: 'Guide written.',
      mailIds: { length: 1 }
    })
    // A question's card keeps its answer, and lists no other mail, so the rest stays in the chat.
    expect(card(question.message.id)).toMatchObject({
      answer: 'Which language?',
      mailIds: { length: 1 }
    })
    expect(card(followUp.message.id)).toMatchObject({
      answer: 'Published.',
      mailIds: { length: 3 }
    })

    await goOn('Guide written.', 'Add a summary', 'Summary added.')
    expect(card(first.message.id)).toMatchObject({
      answer: 'Summary added.',
      mailIds: { length: 2 }
    })
  })

  it('shows a declined or unpaired follow-up on its own card, and not on the first', async () => {
    await rig.allowed()
    const first = await rig.ask({ type: 'handoff', subject: 'Write the guide' })
    await answer(first.message.id, 'On it.')
    const followUp = (params: Record<string, unknown>) =>
      rig.ask({ threadId: first.message.id, subject: 'Next', ...params })
    const settled = (id: string, outcome: string, reason: string) =>
      vi.waitFor(() =>
        expect(card(id)).toMatchObject({ outcome, answer: reason, mailIds: [expect.any(String)] })
      )

    for (const type of ['handoff', 'question']) {
      const gone = await followUp({ type, to: 'bot:gone' })
      await settled(gone.message.id, 'dropped', "No active bot named gone on Alice's Mac.")
    }

    await rig.setAccess(false)
    const denied = await followUp({ type: 'handoff' })
    await vi.waitFor(async () => expect(await rig.cards()).toHaveLength(1))
    await rig.call('pairedServerAsks.decide', { messageId: denied.message.id, decision: 'deny' })
    await settled(denied.message.id, 'dropped', "Declined on Alice's Mac.")

    const held = await followUp({ type: 'handoff' })
    await vi.waitFor(async () => expect(await rig.cards()).toHaveLength(1))
    await settlePairedServerAsksOnRemoval(rig.computer.runtime, 'env_s')
    await settled(held.message.id, 'unanswered', "Alice's Mac was unpaired from this computer.")

    expect(card(first.message.id)).toMatchObject({ answer: 'On it.', mailIds: { length: 1 } })
  })
})
