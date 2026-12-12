// @orca-isolated-worker -- The chat record harness owns its journal workers.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { AgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { agentSessionAttachmentStoreRoot } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { claimAgentSessionAttachmentsInTransaction } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../../../../../native-chat/testing/agent-session-record-test-fixture'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStore
} from '../../../../agent-session/records/agent-session-record-store-test-harness'
import {
  seedTestAgentSessionRecordStore,
  withTestAgentSessionDatabase
} from '../../../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import { botChat, receiveBotHomeMail } from '../federation/sending-bot-turn.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { memoryBotItemsRemote } from './bot-recipient.test-fixture'
import { mapRuntimeError } from '../../../responses/rpc-response'

const HOME = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
const OWNER = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')
const OWNER_ADDRESS = `orca_session_id:${OWNER}`
const HOME_ADDRESS = `orca_session_id:${HOME}`
const UNSENT = { code: 'item_chat_unavailable', data: { messageSent: false } }

describe('orchestration.send with an Item chat requirement', () => {
  const harness = createOrchestrationRpcHarness()
  let directory: string
  let items: BotItemsStore
  let chatStore: Awaited<ReturnType<typeof openTestAgentSessionRecordStore>>
  let rpc: ReturnType<typeof harness.setup>
  let item: { uid: string; number: string }
  let attachment: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'orca-item-chat-delivery-'))
    rpc = harness.setup(false)
    const home = botChat('Docs', HOME)
    await seedTestAgentSessionRecordStore(directory, {
      records: [HOME, OWNER].map((sessionId) =>
        agentSessionRecordFixture({
          sessionId,
          location: { workspaceId: folderWorkspaceKey(home.bot.folderWorkspaceId) }
        })
      ),
      sessionTabs: [HOME, OWNER].map((sessionId) => ({ sessionId, tabId: `tab_${sessionId}` }))
    })
    chatStore = await openTestAgentSessionRecordStore(directory)
    receiveBotHomeMail(rpc.runtime, home, { store: chatStore })
    vi.spyOn(rpc.runtime, 'projectStructuredAgentSessionTab').mockImplementation(() => {})

    items = BotItemsStore.open(':memory:')
    vi.spyOn(rpc.runtime.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
    const { uid } = items.add(
      {
        ownerBotId: home.bot.id,
        chatId: OWNER,
        source: { kind: 'chat', title: 'Review' },
        title: 'Review sample',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: home.bot.id, chatId: OWNER }
    )
    item = { uid, number: String(items.get(uid)!.number) }

    attachment = join(directory, 'sample.txt')
    await writeFile(attachment, 'sample')
    const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(directory), {
      hasSession: (id) => chatStore.getRecord(id) !== null
    })
    const journal = openTestJournalHostDatabase(directory)
    setAgentSessionAttachmentStore(store, async (sessionId, body) => {
      journal.writeAutocommit((sql) =>
        claimAgentSessionAttachmentsInTransaction(sql, {
          stateDirectory: directory,
          sessionId,
          body,
          required: true,
          now: 1
        })
      )
    })
  })

  afterEach(async () => {
    setAgentSessionAttachmentStore(null)
    setStructuredAgentSessionHost(null)
    items?.dispose()
    harness.cleanup()
    vi.restoreAllMocks()
    await closeTestAgentSessionRecordStores()
    await closeTestJournalHostDatabases()
    if (directory) {
      await rm(directory, { recursive: true, force: true })
    }
  })

  function send(options: { requireItemChat?: true; files?: string[]; subject?: string }) {
    return harness.call(
      'orchestration.send',
      {
        from: 'term_coord',
        to: 'bot:Docs',
        type: 'question',
        subject: 'Review sample',
        item: item.number,
        ...options
      },
      rpc.ctx
    )
  }

  const close = () => chatStore.setSessionTabVisibility(OWNER, false)
  const messages = () => rpc.db.db.prepare('SELECT to_handle, subject FROM messages').all()
  const claims = () =>
    withTestAgentSessionDatabase(directory, (sql) =>
      sql.prepare('SELECT session_id FROM agent_session_attachment_claims').all()
    )
  function expectItemAt(address: string) {
    expect(rpc.db.getUnreadMessages(address)).toMatchObject([
      { to_handle: address, body: expect.stringContaining('sample.txt') }
    ])
    expect(rpc.db.db.prepare('SELECT record FROM bot_requests').all()).toEqual([
      { record: expect.stringContaining(`"item":"${item.uid}"`) }
    ])
  }

  function closeDuringAdmission() {
    rpc.db.createRun({
      objective: 'Review sample',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: OWNER
    })
    const host = getStructuredAgentSessionHost()!
    const conversation = host.conversation.bind(host)
    // The addressed chat's queue is read after routing and attachment admission, before saving mail.
    vi.spyOn(host, 'conversation').mockImplementationOnce(async (sessionId) => {
      await close()
      return conversation(sessionId)
    })
  }

  it('keeps the Item UID and attachment on the live chat and refuses the next send once it closes', async () => {
    await send({ requireItemChat: true, files: [attachment] })
    expectItemAt(OWNER_ADDRESS)
    expect(await claims()).toEqual([{ session_id: OWNER }])

    await close()
    await expect(send({ requireItemChat: true, subject: 'Follow up' })).rejects.toMatchObject(
      UNSENT
    )
    expect(messages()).toEqual([{ to_handle: OWNER_ADDRESS, subject: 'Review sample' }])
    expect(await claims()).toEqual([{ session_id: OWNER }])
  })

  it('reaches the client as item_chat_unavailable when the Item chat is closed', async () => {
    await close()
    const refusal = await send({ requireItemChat: true }).catch((error: unknown) => error)
    expect(mapRuntimeError('req', { runtimeId: 'rt' }, refusal).error).toMatchObject(UNSENT)
  })

  it('allows Home Chat and its attachment only on the default send when the Item chat is closed', async () => {
    await close()
    await expect(send({ requireItemChat: true, files: [attachment] })).rejects.toMatchObject(UNSENT)
    expect(messages()).toEqual([])
    expect(await claims()).toEqual([])

    await send({ files: [attachment] })
    expectItemAt(HOME_ADDRESS)
    expect(messages()).toEqual([{ to_handle: HOME_ADDRESS, subject: 'Review sample' }])
    expect(await claims()).toEqual([{ session_id: HOME }])
  })

  it('refuses when the selected chat closes before admission even with a Run mailbox', async () => {
    closeDuringAdmission()
    await expect(send({ requireItemChat: true })).rejects.toMatchObject(UNSENT)
    expect(chatStore.isSessionTabRetired(OWNER)).toBe(true)
    expect(messages()).toEqual([])
    expect(await claims()).toEqual([])
  })

  it('leaves an admitted attachment claim with the closed chat and stores no mail in any mailbox', async () => {
    closeDuringAdmission()
    await expect(send({ requireItemChat: true, files: [attachment] })).rejects.toMatchObject(UNSENT)
    expect(chatStore.isSessionTabRetired(OWNER)).toBe(true)
    expect(messages()).toEqual([])
    expect(await claims()).toEqual([{ session_id: OWNER }])
  })
})
