import { describe, expect, it, vi } from 'vitest'
import type * as RecipientRouting from '../messaging/recipient-routing'
import { getPairedServerAsk } from '../../../../orchestration/db/federation/paired-server-asks-store'
import { admitPairedServerAsks } from '../../../../orchestration/federation/paired-server-asks/paired-server-ask-admission'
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

describe('paired-server ask admission and Off races', () => {
  const rig = usePairedServerRig()
  const { listening, allowed, setAccess, ask, cards, askerMail } = rig

  function pauseNextServerNameLookup() {
    const runtime = rig.computer.runtime
    const resolveServer = runtime.parts.orchestration.resolveOrchestrationWorkerServer.bind(
      runtime.parts.orchestration
    )
    let entered = () => {}
    const atLookup = new Promise<void>((resolve) => {
      entered = resolve
    })
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(
      runtime.parts.orchestration,
      'resolveOrchestrationWorkerServer'
    ).mockImplementationOnce(async (selector) => {
      entered()
      await gate
      return resolveServer(selector)
    })
    return { atLookup, release }
  }

  it('rolls back delivery atomically if the switch turns Off after name lookup before SQLite commit', async () => {
    await allowed()
    const db = rig.computer.db
    const originalAdmit = db.botRequests.admitBotRequest.bind(db.botRequests)
    let flipped = false
    vi.spyOn(db.botRequests, 'admitBotRequest').mockImplementationOnce((input) => {
      // Simulate Off landing right before the admission savepoint commits.
      if (input.message.id) {
        db.db
          .prepare("UPDATE paired_server_asks SET state = 'card' WHERE message_id = ?")
          .run(input.message.id)
      }
      flipped = true
      return originalAdmit(input)
    })

    const sent = await ask({ subject: 'Atomic rollback on late Off' })
    await vi.waitFor(() => expect(flipped).toBe(true))
    await vi.waitFor(async () =>
      expect((await cards()).map((card) => card.messageId)).toEqual([sent.message.id])
    )

    expect(db.inbox.getUnreadMessages(DOCS_HOME)).toEqual([])
    expect(db.botRequests.getBotRequest(sent.message.id)).toBeUndefined()
    expect(db.inbox.getMessageById(sent.message.id)).toBeUndefined()
    expect(getPairedServerAsk(db, sent.message.id)?.state).toBe('card')
  })

  it("keeps an allowed ask waiting while its server can't be read, then takes it as the owner's", async () => {
    await listening()
    const { db, runtime } = rig.computer
    const { id } = (await ask({ subject: 'Read later' })).message
    await vi.waitFor(() => expect(getPairedServerAsk(db, id)?.state).toBe('card'))
    const unreadable = vi
      .spyOn(runtime.parts.orchestration, 'resolveOrchestrationWorkerServer')
      .mockRejectedValue(new Error('unreadable'))
    db.db.prepare("UPDATE paired_server_asks SET state = 'admit'").run()
    await admitPairedServerAsks(runtime)
    expect(getPairedServerAsk(db, id)?.state).toBe('admit')
    unreadable.mockRestore()
    await admitPairedServerAsks(runtime)
    await vi.waitFor(() => expect(db.botRequests.getBotRequest(id)).toBeDefined())
    const { askers } = JSON.parse(db.botRequests.getBotRequest(id)!.record)
    expect(askers).toContainEqual({ kind: 'owner' })
    expect(JSON.stringify(askers)).not.toContain('person')
  })

  it('delivers each ask once with no double delivery across concurrent Off and On while a pass waits', async () => {
    await listening()
    const first = await ask({ subject: 'First' })
    const second = await ask({ subject: 'Second' })
    await vi.waitFor(() =>
      expect(rig.computer.db.db.prepare('SELECT 1 FROM paired_server_asks').all()).toHaveLength(2)
    )

    rig.computer.db.db.prepare("UPDATE paired_server_asks SET state = 'admit'").run()

    const { atLookup, release } = pauseNextServerNameLookup()
    const pass = admitPairedServerAsks(rig.computer.runtime)
    await atLookup

    await setAccess(false)
    await setAccess(true)
    release()
    await pass

    await vi.waitFor(() =>
      expect(rig.computer.db.inbox.getUnreadMessages(DOCS_HOME)).toHaveLength(2)
    )
    expect(
      rig.computer.db.inbox
        .getUnreadMessages(DOCS_HOME)
        .map((mail) => mail.id)
        .sort()
    ).toEqual([first.message.id, second.message.id].sort())
    expect(await cards()).toEqual([])
    expect(askerMail()).toEqual([])
  })
})
