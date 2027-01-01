import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentSessionAttachmentUploadIdOfPath } from '#shared/agent-session/agent-session-attachments'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { handOverReplacedBotChatRuns } from '../../../../../bots/chats/bot-chat-replacement'
import { botItemCommentAttachmentBody } from '../../../../../bots/items/bot-item-comment-attachment-body'
import {
  botItemViewsFromRows,
  type BotItemViewDeps
} from '../../../../../bots/items/bot-item-views'
import { eventViewOf } from '../../../../../bots/items/bot-items-rows'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { handOverBotChatToHome } from '../../../../../bots/runs/bot-side-chat-handover'
import { claimAgentSessionAttachmentsInTransaction } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  agentSessionAttachmentStoreRoot,
  type AgentSessionAttachmentReferrer
} from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../../../../../native-chat/testing/agent-session-record-test-fixture'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { RpcDispatcher } from '../../../dispatcher'
import { noClientBrowserPages } from '../../../testing/no-client-browser-pages.test-fixtures'
import { BOT_ITEMS_METHODS } from './bots-items'
import { botItemMailId, sendBotItemMail } from './items-mail'
import { memoryBotItemsRemote } from '../../orchestration/messaging/bot-recipient.test-fixture'

const SIDE = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1301')
const HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1302')
const OTHER_HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1303')
const PRIVATE = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1304')
const MAKER = makeTestBot({
  id: 'maker',
  folderWorkspaceId: 'maker-home',
  chatSessionId: HOME
})
const FIXER = makeTestBot({
  id: 'fixer',
  folderWorkspaceId: 'fixer-home',
  chatSessionId: OTHER_HOME
})
const SIDE_BOT = { kind: 'bot', botId: 'maker', chatId: SIDE } as const

let dir: string
let items: BotItemsStore
let mail: OrchestrationDb
let attachments: AgentSessionAttachmentStore
let claims: (sessionId: string) => string[]
let claim: (sessionId: string, path: string) => void
let runtime: OrcaRuntimeService
const closed = new Set<string>()
const looks = new Map<string, string>()
const VIEW_DEPS: BotItemViewDeps = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these items have no links, so only the empty reads run.
  join: { automationsById: () => new Map() } as unknown as BotItemViewDeps['join'],
  bots: () => [MAKER, FIXER],
  owningChat: () => ({ id: SIDE, kind: 'chat', title: null })
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-item-taken-over-'))
  items = BotItemsStore.open(join(dir, 'items.sqlite'))
  mail = new OrchestrationDb(':memory:')
  const journal = openTestJournalHostDatabase(dir)
  const claimRows = (column: 'session_id' | 'upload_id', where: string, id: string) =>
    journal.db
      .prepare(`SELECT ${column} AS id FROM agent_session_attachment_claims WHERE ${where} = ?`)
      .all(id)
      .map((row) => String(row.id))
      .sort()
  claims = (sessionId) => claimRows('upload_id', 'session_id', sessionId)
  attachments = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(dir), {
    hasSession: () => true,
    claimingSessions: async (uploadId) => claimRows('session_id', 'upload_id', uploadId),
    claimedUploads: async (sessionId) => claims(sessionId)
  })
  const claimBody = (sessionId: string, body: AgentSessionAttachmentReferrer) =>
    journal.writeAutocommit((db) =>
      claimAgentSessionAttachmentsInTransaction(db, {
        stateDirectory: dir,
        sessionId,
        body,
        required: true,
        now: 1
      })
    )
  claim = (sessionId, path) => void claimBody(sessionId, botItemCommentAttachmentBody(path, []))
  setAgentSessionAttachmentStore(attachments, async (sessionId, body) => {
    claimBody(sessionId, body)
  })
  closed.clear()
  looks.clear()
  const chats = new Map(
    [
      [SIDE, 'maker-home'],
      [HOME, 'maker-home'],
      [OTHER_HOME, 'fixer-home']
    ].map(([sessionId, folder]) => [
      sessionId,
      agentSessionConversationView(
        agentSessionRecordFixture({
          sessionId,
          location: { workspaceId: folderWorkspaceKey(folder!) }
        })
      )
    ])
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the read-side host seam is used.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getConversation: (id: string) => chats.get(id) ?? null,
        listConversations: () => [...chats.values()],
        isSessionTabRetired: (id: string) => closed.has(id)
      }
    },
    captureAgentStartDestination: () => null
  } as unknown as StructuredAgentSessionHost)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these ports are used, over real item, attachment and mail stores.
  runtime = {
    parts: {
      host: { getRuntimeId: () => 'seeded-runtime' },
      browser: noClientBrowserPages,
      commands: { automations: { list: () => [] } },
      bots: {
        lookAround: { botOfLook: (id: string) => looks.get(id) ?? null, botOfTidyUp: () => null },
        botItems: {
          store: () => memoryBotItemsRemote(items),
          showView: async (item: BotItemRecord, after: number, limit: number) => {
            const { rows, events } = items.showRows(item.uid, after, limit)
            const [view] = await botItemViewsFromRows(VIEW_DEPS, [item], rows, false)
            return { item: view, events: events.map(eventViewOf) }
          },
          openedStore: () => memoryBotItemsRemote(items),
          existingStore: async () => memoryBotItemsRemote(items),
          chatRootOf: (id: string) => id,
          chatSource: () => ({ kind: 'home', title: null }),
          owningChat: () => ({ id: SIDE, kind: 'chat', title: null })
        },
        records: {
          list: () => [MAKER, FIXER],
          assertEnabled: () => {},
          setHome: async () => MAKER,
          workChoices: () => BOT_WORK_CHOICE_DEFAULTS
        }
      },
      orchestration: {
        getOrchestrationDb: () => mail,
        getExistingOrchestrationDb: () => mail
      },
      chatHost: { ensureStructuredAgentSessionHost: async () => {} },
      chats: { publishStructuredAgentSessionTab: async () => {}, chatTabPersonOf: () => 'owner' },
      mail: { notifyMessageArrived: () => {} }
    }
  } as unknown as OrcaRuntimeService
})

afterEach(async () => {
  setAgentSessionAttachmentStore(null)
  setStructuredAgentSessionHost(null)
  items.dispose()
  mail.close()
  await closeTestJournalHostDatabases()
  await rm(dir, { recursive: true, force: true })
})

/** An item in the side chat with an owner image, a bot file, a lost file, and another chat's file the
 *  bot only wrote the path of; returns the uploads a chat it goes to may open. */
async function itemWithFiles(title: string) {
  const { uid } = items.add(
    {
      ownerBotId: 'maker',
      chatId: SIDE,
      source: { kind: 'chat', title: null },
      title,
      status: 'working',
      links: []
    },
    SIDE_BOT
  )
  const image = await attachments.storeFile('proof.png', Buffer.from('png'))
  const file = await attachments.storeFile('build log.txt', Buffer.from('log'))
  const foreign = await attachments.storeFile('salary.txt', Buffer.from('secret'))
  claim(SIDE, file)
  claim(PRIVATE, foreign)
  const lost = join(attachments.rootDir, '11111111-1111-4111-8111-111111111111', 'lost.png')
  items.ownerComment(uid, 'Match this', { kind: 'owner' }, [
    { path: image, name: 'proof.png', bytes: 3 },
    { path: lost, name: 'lost.png', bytes: 3 }
  ])
  items.comment(uid, `Built it\n\n@"${file}" @"${foreign}"`, SIDE_BOT, [])
  items.markMailSent(items.owedMail(0).mails.flatMap((m) => m.changes.map(({ event }) => event.id)))
  const uploads = [image, file].map((path) => agentSessionAttachmentUploadIdOfPath(path)!).sort()
  return { uid, uploads }
}

it("claims a reassigned item's earlier files for the chat it goes to, and no other item's", async () => {
  await itemWithFiles('Unrelated')
  const { uid, uploads } = await itemWithFiles('Fix the header')
  items.reassign(
    uid,
    { kind: 'bot', botId: 'fixer', name: 'Fixer', chatId: OTHER_HOME },
    SIDE_BOT,
    { fromBotId: 'maker' }
  )
  const [owed] = items.owedMail(0).mails

  expect(await sendBotItemMail(runtime, owed!)).toBe(true)

  expect(claims(OTHER_HOME)).toEqual(uploads)
  const sent = mail.inbox.getMessageById(botItemMailId(owed!.id))
  expect(sent?.to_handle).toBe(`orca_session_id:${OTHER_HOME}`)
  expect(sent?.body).not.toContain('expired')
})

it("claims a closed side chat's item files for Home Chat", async () => {
  const { uploads } = await itemWithFiles('Keep the PR green')
  closed.add(SIDE)
  await handOverBotChatToHome(runtime, MAKER, {
    sessionIds: [SIDE],
    chatId: SIDE,
    reason: 'closed'
  })
  expect(claims(HOME)).toEqual(uploads)
})

it("claims a replaced chat's item files for the chat that takes its place", async () => {
  const { uploads } = await itemWithFiles('Keep the PR green')
  await handOverReplacedBotChatRuns(runtime, MAKER, SIDE, HOME)
  expect(claims(HOME)).toEqual(uploads)
})

it("claims a shown item's files only for the verified chat that reads it", async () => {
  await itemWithFiles('Unrelated')
  const { uid, uploads } = await itemWithFiles('Fix the header')
  const show = BOT_ITEMS_METHODS.find((method) => method.name === 'bots.items.show')!
  const showTo = (orchestrationCaller?: { sessionId: string }) =>
    show.handler(
      { item: uid, callerSessionId: OTHER_HOME },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
      { runtime, orchestrationCaller } as never
    )

  await showTo()
  looks.set(OTHER_HOME, 'fixer')
  await showTo({ sessionId: OTHER_HOME })
  expect(claims(OTHER_HOME)).toEqual([])

  looks.clear()
  await showTo({ sessionId: OTHER_HOME })
  expect(claims(OTHER_HOME)).toEqual(uploads)
})

it('serializes only selected item metadata from the requested bot', async () => {
  const seed = (botId: string, label: string, chatId = SIDE) => {
    const actor = { kind: 'bot', botId, chatId } as const
    const { uid } = items.add(
      {
        ownerBotId: botId,
        chatId,
        source: { kind: 'chat', title: null },
        title: `title-canary-${label}`,
        description: `body-canary-${label}`,
        status: 'working',
        links: []
      },
      actor,
      1_800_000_000_000
    )
    items.comment(uid, `history-canary-${label}`, actor, [], 1_800_000_000_001)
    return uid
  }
  const uid = seed('maker', 'selected')
  seed('maker', 'unselected')
  seed('fixer', 'other-bot', OTHER_HOME)
  seed('maker', 'second-selected')
  const dispatcher = new RpcDispatcher({ runtime, methods: BOT_ITEMS_METHODS })
  const read = async (method: string, params: unknown) => {
    let frame = ''
    await dispatcher.dispatchStreaming(
      { id: 'fixture', authToken: 'fixture', method, params },
      (response) => {
        frame = response
      }
    )
    return frame
  }

  const before = await read('bots.items.show', { item: '1' })
  expect(before).toContain('title-canary-selected')
  expect(before).toContain('body-canary-selected')
  expect(before).toContain('history-canary-selected')

  const request = { bot: 'maker', numbers: [4, 3, 1, 99], fields: ['status', 'version'] }
  const frame = await read('bots.items.metadata', request)
  expect(JSON.parse(frame)).toMatchObject({ ok: true })
  expect(JSON.parse(frame).result).toEqual({
    botId: 'maker',
    items: [
      { number: 4, status: 'working', version: 2 },
      { number: 1, status: 'working', version: 2 }
    ],
    missing: [3, 99]
  })
  expect(frame).not.toContain('-canary-')

  items.comment(uid, 'history-canary-new', SIDE_BOT, [], 1_800_000_000_002)
  const later = await read('bots.items.metadata', {
    ...request,
    numbers: [1],
    fields: ['updatedAt', 'version']
  })
  expect(JSON.parse(later).result).toEqual({
    botId: 'maker',
    items: [{ number: 1, updatedAt: 1_800_000_000_002, version: 3 }],
    missing: []
  })
})
