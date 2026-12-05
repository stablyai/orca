// Item numbers are each computer's own: none crosses a pairing in mail or a pulled ask.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { BotChangeScope } from '../../../../../../shared/bots/bot-change-scope'
import {
  getPairedServerAsk,
  holdPairedServerAsk
} from '../../../../orchestration/db/federation/paired-server-asks-store'
import { activePairedServerAsks } from '../../../../orchestration/federation/paired-server-asks/paired-server-asks-loop'
import { admitPairedServerAsks } from '../../../../orchestration/federation/paired-server-asks/paired-server-ask-admission'
import {
  forgetPairedServerAsksOf,
  settlePairedServerAsksOnRemoval
} from '../../../../orchestration/federation/paired-server-asks/paired-server-ask-removal'
import { importPairedServerItem } from '../../../../orchestration/federation/paired-server-asks/paired-server-ask-import'
import { onPeerMailQueued } from '../../../../orchestration/federation/peer-mail/peer-mail-waiters'
import type * as RecipientRouting from '../messaging/recipient-routing'
import { DOCS_HOME, usePairedServerRig } from './paired-server-rig.test-fixture'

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

const DECLINED = "Declined on Alice's Mac."
const CONVERSATION = 'peerconv_0000000000aa'
const RECEIVER_REFUSAL = /can't name an item: item numbers differ between computers/

describe('item numbers across a pairing', () => {
  const rig = usePairedServerRig()
  const { call, listening, ask, cards, awaiting, access, askerMail } = rig

  /** Whether each wake of the return flush and each card notice ran outside any transaction. */
  let wakes: boolean[]
  let notices: (BotChangeScope & { inTransaction: boolean })[]
  let stopWakes: () => void
  beforeEach(() => {
    wakes = []
    notices = []
    const db = rig.computer.db.db
    stopWakes = onPeerMailQueued(db, () => wakes.push(db.isTransaction))
    const runtime = rig.computer.runtime
    const notify = runtime.notifyBotsChanged.bind(runtime)
    vi.spyOn(runtime, 'notifyBotsChanged').mockImplementation((event) => {
      notices.push({ ...event, inTransaction: db.isTransaction })
      notify(event)
    })
  })
  afterEach(() => stopWakes())

  const relayRows = (conversationId: string) =>
    rig.computer.db.db
      .prepare(
        "SELECT message_id FROM federation_relay_items WHERE dispatch_id = ? AND direction = 'to_home'"
      )
      .all(conversationId)
      .map((row) => String(row.message_id))
  const heldIds = () =>
    rig.computer.db.db
      .prepare('SELECT message_id FROM paired_server_asks ORDER BY message_id')
      .all()
      .map((row) => String(row.message_id))
  const conversationOf = (messageId: string) =>
    String(
      rig.server.db.db
        .prepare('SELECT dispatch_id FROM federation_relay_items WHERE message_id = ?')
        .get(messageId)?.dispatch_id
    )
  const failDeclineOf = (messageId: string) =>
    rig.computer.db.db.exec(
      `CREATE TEMP TRIGGER fail_decline BEFORE INSERT ON federation_relay_items
       WHEN NEW.message_id = '${messageId}_declined' BEGIN SELECT RAISE(ABORT, 'injected'); END`
    )
  const withItem = (payload: string) => JSON.stringify({ ...JSON.parse(payload), item: '42' })
  const cardNotices = () => notices.filter((notice) => notice.kinds?.includes('bot'))

  /** A modified server's ask names an item: every pulled ask gets `item` added in flight. */
  function serverAddsItemToAsks() {
    const dispatcher = rig.server.dispatcher
    const dispatch = dispatcher.dispatch.bind(dispatcher)
    vi.spyOn(dispatcher, 'dispatch').mockImplementation(async (request, options) => {
      const response = await dispatch(request, options)
      if (request.method !== 'orchestration.peerMailPull' || !response.ok) {
        return response
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pull answers with its items.
      const result = response.result as { items: { kind?: string; payload: string }[] }
      return {
        ...response,
        result: {
          ...result,
          items: result.items.map((item) =>
            item.kind === 'client_ask' ? { ...item, payload: withItem(item.payload) } : item
          )
        }
      }
    })
  }

  /** Two asks to Docs waiting behind the server's prompt. */
  async function twoWaitingAsks() {
    await listening()
    const first = await ask({ subject: 'First' })
    const second = await ask({ subject: 'Second' })
    await vi.waitFor(() => expect(heldIds()).toHaveLength(2))
    wakes.length = 0
    notices.length = 0
    return { first: first.message.id, second: second.message.id }
  }

  describe('a pulled ask naming an item', () => {
    it('is declined once, never shown or admitted, and its question settles', async () => {
      serverAddsItemToAsks()
      await listening()
      const sent = await ask()

      await vi.waitFor(() => expect(askerMail()).toEqual([DECLINED]))
      expect(await cards()).toEqual([])
      expect(heldIds()).toEqual([])
      expect(rig.computer.db.getUnreadMessages(DOCS_HOME)).toEqual([])
      expect(awaiting(sent.message.id)).toBeNull()
      expect(wakes).not.toHaveLength(0)
      expect(wakes.every((inTransaction) => !inTransaction)).toBe(true)

      // Imported again: nothing more is queued.
      const conversationId = conversationOf(sent.message.id)
      const payload = String(
        rig.server.db.db
          .prepare('SELECT payload FROM federation_relay_items WHERE message_id = ?')
          .get(sent.message.id)?.payload
      )
      await importPairedServerItem(
        rig.computer.runtime,
        rig.computer.db,
        activePairedServerAsks(rig.computer.runtime, 'env_s')!,
        {
          conversationId,
          messageId: sent.message.id,
          kind: 'client_ask',
          payload: withItem(payload)
        }
      )
      expect(relayRows(conversationId)).toEqual([`${sent.message.id}_declined`])
    })

    it('leaves no conversation and wakes nothing when its decline rolls back', async () => {
      await listening()
      failDeclineOf('m_rolled_back')

      await expect(
        importPairedServerItem(
          rig.computer.runtime,
          rig.computer.db,
          activePairedServerAsks(rig.computer.runtime, 'env_s')!,
          {
            conversationId: CONVERSATION,
            messageId: 'm_rolled_back',
            kind: 'client_ask',
            payload: JSON.stringify({
              to: 'bot:docs',
              senderLabel: 'Ranger',
              subject: 'Hi',
              type: 'question',
              rootSession: 'orca_session_id:x',
              item: '42'
            })
          }
        )
      ).rejects.toThrow('injected')

      expect(rig.computer.db.getPeerMailConversation(CONVERSATION)).toBeUndefined()
      expect(relayRows(CONVERSATION)).toEqual([])
      expect(wakes).toEqual([])
    })
  })

  describe('a held prompt whose ask names an item or cannot be read', () => {
    it.each(['allow', 'always', 'once'])(
      '%s declines it alone, leaves the switch off and admits nothing',
      async (decision) => {
        const { first, second } = await twoWaitingAsks()
        rig.computer.db.db
          .prepare('UPDATE paired_server_asks SET payload = ? WHERE message_id = ?')
          .run(withItem(getPairedServerAsk(rig.computer.db, first)!.payload), first)

        expect(await call('pairedServerAsks.decide', { messageId: first, decision })).toEqual({
          decided: true
        })

        expect(access()).toBeNull()
        expect(heldIds()).toEqual([second])
        expect(relayRows(conversationOf(first))).toEqual([`${first}_declined`])
        expect(rig.computer.db.getUnreadMessages(DOCS_HOME)).toEqual([])
        expect((await cards()).map((card) => card.messageId)).toEqual([second])
        await vi.waitFor(() => expect(askerMail()).toEqual([DECLINED]))
        expect(wakes.every((inTransaction) => !inTransaction)).toBe(true)
        expect(notices.every((notice) => !notice.inTransaction)).toBe(true)
      }
    )

    it('an unreadable prompt answered allow grants nothing', async () => {
      holdPairedServerAsk(rig.computer.db, {
        message_id: 'm_broken',
        conversation_id: CONVERSATION,
        server_key: 'fingerprint_s',
        environment_id: 'env_s',
        root_session: 'orca_session_id:x',
        bot_id: 'docs',
        payload: '{not json',
        state: 'card'
      })

      expect(
        await call('pairedServerAsks.decide', { messageId: 'm_broken', decision: 'allow' })
      ).toEqual({ decided: true })

      expect(access()).toBeNull()
      expect(heldIds()).toEqual([])
      expect(relayRows(CONVERSATION)).toEqual(['m_broken_declined'])
    })

    it('an admitted ask naming an item is declined by the receiving guard', async () => {
      const { first } = await twoWaitingAsks()
      rig.computer.db.db
        .prepare("UPDATE paired_server_asks SET payload = ?, state = 'admit' WHERE message_id = ?")
        .run(withItem(getPairedServerAsk(rig.computer.db, first)!.payload), first)

      await admitPairedServerAsks(rig.computer.runtime)

      expect(getPairedServerAsk(rig.computer.db, first)).toBeUndefined()
      expect(relayRows(conversationOf(first))).toEqual([`${first}_declined`])
      expect(rig.computer.db.getUnreadMessages(DOCS_HOME)).toEqual([])
      expect(rig.computer.db.getBotRequest(first)).toBeFalsy()
    })
  })

  describe('turning the switch off', () => {
    it('wakes the return flush only after its write commits', async () => {
      await twoWaitingAsks()

      await call('pairedServerAsks.setServerAccess', { environmentId: 'env_s', allowed: false })

      expect(wakes).toEqual([false])
      expect(cardNotices().map((notice) => notice.inTransaction)).toEqual([false])
    })
  })

  describe('declines already saved when a later one fails', () => {
    it('a deleted agent: the saved decline goes back, the failed row stays', async () => {
      const { first, second } = await twoWaitingAsks()
      failDeclineOf(second)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      forgetPairedServerAsksOf(rig.computer.runtime, 'docs')

      expect(warn).toHaveBeenCalled()
      expect(heldIds()).toEqual([second])
      expect(wakes).toEqual([false])
      expect(cardNotices().map(({ botIds, inTransaction }) => ({ botIds, inTransaction }))).toEqual(
        [{ botIds: ['docs'], inTransaction: false }]
      )
      await vi.waitFor(() => expect(askerMail()).toEqual([DECLINED]))
      expect(relayRows(conversationOf(first))).toEqual([`${first}_declined`])
    })

    it('a removed pairing: the saved decline is announced and the route is kept', async () => {
      const { second } = await twoWaitingAsks()
      failDeclineOf(second)

      await expect(settlePairedServerAsksOnRemoval(rig.computer.runtime, 'env_s')).rejects.toThrow(
        'injected'
      )

      expect(heldIds()).toEqual([second])
      expect(wakes).toEqual([false])
      expect(cardNotices().map(({ botIds }) => botIds)).toEqual([['docs']])
    })
  })

  describe('mail naming an item', () => {
    let count = 0
    const deliver = (params: Record<string, unknown>) =>
      rig.transport.call(
        'env_s',
        'orchestration.peerMailDeliver',
        {
          conversationId: CONVERSATION,
          messageId: 'msg_0000000000aa',
          to: 'bot:ranger',
          senderLabel: "Docs on Alice's Mac",
          subject: 'About 42',
          type: 'question',
          ...params
        },
        30_000
      )

    it('is refused on the sending computer before the server is called', async () => {
      // What the send asks of the server. The ask pull loop opening the database starts is stopped first.
      const calls: string[] = []
      const runtime = rig.computer.runtime
      runtime.stopOrchestrationFederationRelay()
      const callServer = runtime.callOrchestrationWorkerServer.bind(runtime)
      vi.spyOn(runtime, 'callOrchestrationWorkerServer').mockImplementation((...args) => {
        calls.push(args[1])
        return callServer(...args)
      })
      count += 1

      const sent = await rig.computer.dispatcher.dispatch({
        id: `send_${count}`,
        authToken: 'local',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        orchestrationRequestId: 'request_item_1',
        method: 'orchestration.send',
        params: {
          from: 'term_a',
          on: 'Build Box',
          to: 'bot:ranger',
          item: '42',
          subject: 'About 42',
          type: 'question'
        }
      })

      expect(sent).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: expect.stringContaining(
            "--item can't be used with --on: item numbers differ between computers."
          ),
          data: { effectsApplied: false, requestId: 'request_item_1' }
        }
      })
      expect(sent.ok ? '' : sent.error.message).toContain(
        'An earlier attempt with request ID request_item_1 may already have been delivered'
      )
      expect(calls).toEqual([])
      const counts = rig.computer.db.db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM mutation_receipts) AS receipts,
                  (SELECT COUNT(*) FROM peer_mail_conversations) AS conversations,
                  (SELECT COUNT(*) FROM peer_questions_out) AS questions`
        )
        .get()
      expect(counts).toEqual({ receipts: 0, conversations: 0, questions: 0 })
    })

    it.each([
      ['a bot', 'bot:ranger'],
      ['an agent', 'orca_session_id:33333333-3333-4333-8333-333333333333']
    ])('is refused when it reaches %s here fresh, storing nothing', async (_, to) => {
      const refused = await deliver({ to, item: '42' })

      expect(refused).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', data: { effectsApplied: false } }
      })
      expect(refused.ok ? '' : refused.error.message).toMatch(RECEIVER_REFUSAL)
      expect(refused.ok ? '' : refused.error.message).not.toContain('eligible')
      expect(rig.server.db.getMessageById('msg_0000000000aa')).toBeFalsy()
      expect(rig.server.db.getPeerMailMessage('msg_0000000000aa')).toBeFalsy()
      expect(rig.server.db.getBotRequest('msg_0000000000aa')).toBeFalsy()
    })

    it('says files sent for it wait for cleanup, with no deadline', async () => {
      const refused = await deliver({ item: '42', attachments: ['/uploads/a/shot.png'] })

      expect(refused.ok ? '' : refused.error.message).toContain(
        'Files uploaded for it stay unclaimed and become eligible for background cleanup after 7 days.'
      )
    })

    it('still answers a retry of mail delivered before, linked or not', async () => {
      expect(await deliver({})).toMatchObject({ ok: true })

      expect(await deliver({ item: '42' })).toMatchObject({
        ok: true,
        result: { message: { id: 'msg_0000000000aa' } }
      })

      rig.server.db.db
        .prepare('DELETE FROM peer_mail_messages WHERE message_id = ?')
        .run('msg_0000000000aa')
      expect(await deliver({ item: '42' })).toMatchObject({ ok: true })
      expect(rig.server.db.getPeerMailMessage('msg_0000000000aa')).toBeTruthy()

      expect(await deliver({ item: '42', conversationId: 'peerconv_0000000000bb' })).toMatchObject({
        ok: false,
        error: { code: 'request_mismatch' }
      })
    })
  })
})
