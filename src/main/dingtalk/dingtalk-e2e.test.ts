import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import {
  fillJournalConnectorReplies,
  recordJournalConnectorReplies,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import Database from '../sqlite/sync-database'
import { exchangeFrame, fakeDingTalkServer } from './__tests__/fake-dingtalk-server'
import { installTestSecretStore } from './__tests__/test-secret-store'
import type { DingTalkConversationSeam } from './dingtalk-bridge'
import { DingTalkHostService, type DingTalkHostDeps } from './dingtalk-host-service'
import { splitDingTalkMarkdown } from './dingtalk-markdown'
import { DingTalkSetup } from './dingtalk-setup'

const GROUP_SEND = '/v1.0/robot/groupMessages/send'
const DM_SEND = '/v1.0/robot/oToMessages/batchSend'
const ROBOT = '/v1.0/im/bot/messages/get'
const RECEIPT_TIME = 1_766_000_000_000

it('pairs in DM, routes an authorized mention, and resumes an owed reply after reopening the real journal', async () => {
  const server = await fakeDingTalkServer()
  const directory = await mkdtemp(join(tmpdir(), 'orca-dingtalk-e2e-'))
  const credentialPath = join(directory, 'apps.enc')
  const journalPath = join(directory, 'journal.db')
  let db = new Database(journalPath)
  migrateJournalDomainSchema(db)
  let markSent: (() => void) | undefined
  const journal: ConnectorReplyJournal = {
    read: async () => readJournalConnectorReplies(db),
    readOwed: async (account, after, limit) =>
      readOwedJournalConnectorReplies(db, account, after, limit),
    fillOutcomes: async (fills) => fillJournalConnectorReplies(db, fills, RECEIPT_TIME) > 0,
    sent: async (keys) => {
      sentJournalConnectorReplies(db, keys, RECEIPT_TIME)
      markSent?.()
    }
  }
  const admissions: string[] = []
  const admitted = Promise.withResolvers<void>()
  const seam: DingTalkConversationSeam = {
    linkedChat: () => null,
    replyTarget: () => null,
    watch: () => () => undefined,
    start: async (_host, conversation, deliveryId, input) => {
      admissions.push(input.prompt)
      recordJournalConnectorReplies(
        db,
        { sessionId: 'saved-chat', epoch: 'initial' },
        'user-row',
        false,
        {
          kind: 'message',
          role: 'user',
          blocks: [],
          connectorDelivery: { conversation, deliveryId, account: input.reply?.account ?? '' }
        }
      )
      const [row] = await journal.read()
      await journal.fillOutcomes([
        {
          account: row.account,
          deliveryId,
          outcome: 'answered',
          answerDeliveryId: deliveryId,
          prose: 'Answer from saved journal'
        }
      ])
      admitted.resolve()
      return { conversation, initial: { outcome: 'accepted' } }
    },
    send: async () => ({ outcome: 'refused', reason: 'chat_gone' }),
    answer: async () => ({ outcome: 'refused', reason: 'prompt_not_pending' }),
    cancel: async () => ({ outcome: 'refused', reason: 'turn_not_running' })
  }
  let bot = makeTestBot({ id: 'orca-bot' })
  const deps: DingTalkHostDeps = {
    credentialPath,
    journal: () => journal,
    getBots: () => [bot],
    updateBot: async (_id, edit) => {
      bot = { ...bot, dingtalkApp: edit(bot).dingtalkApp }
      return bot
    },
    seam: () => seam,
    host: () => ({}),
    changed: () => {},
    http: { baseUrl: server.url, fetch },
    allowLoopback: true
  }
  installTestSecretStore()
  const setup = new DingTalkSetup(deps)
  let host = new DingTalkHostService(deps)
  const dm = {
    senderStaffId: 'owner',
    chatbotCorpId: 'org',
    senderCorpId: 'org',
    conversationType: '1',
    conversationId: 'dm-conv',
    msgtype: 'text'
  }
  try {
    const first = server.nextSocket()
    await host.start()
    await setup.connect(host, bot.id, {
      clientId: 'app-fixture',
      clientSecret: 'secret-fixture'
    })
    const socket = await first
    expect((await readFile(credentialPath)).includes(Buffer.from('secret-fixture'))).toBe(false)
    const pair = host.state()[0].pairingCode
    const paired = server.nextRequest(DM_SEND)
    await exchangeFrame(socket, 'CALLBACK', ROBOT, 'pair', {
      ...dm,
      senderNick: 'Fixture Owner',
      msgId: 'pair-msg',
      text: { content: `pair ${pair}` }
    })
    await paired
    expect(host.state()[0].ownerStaffId).toBe('owner')
    expect(host.state()[0].ownerName).toBe('Fixture Owner')

    const prompt = {
      ...dm,
      senderStaffId: 'fixture-account',
      senderNick: '林夏',
      conversationType: '2',
      conversationId: 'group-conv',
      isInAtList: true,
      msgId: 'group-message',
      text: { content: 'Summarize the fixture' }
    }
    const denied = server.nextRequest(GROUP_SEND)
    await exchangeFrame(socket, 'CALLBACK', ROBOT, 'first-mention', { ...prompt, msgId: 'denied' })
    await denied
    expect(admissions).toEqual([])
    const { people } = await host.people('app-fixture', '')
    expect(people).toEqual([{ staffId: 'fixture-account', name: '林夏' }])
    bot = {
      ...bot,
      members: people.map(({ staffId, name }) => ({
        source: 'dingtalk',
        workspaceId: 'app-fixture',
        id: staffId,
        name
      }))
    }
    await exchangeFrame(socket, 'CALLBACK', ROBOT, 'group', prompt)
    await admitted.promise
    host.stop()
    db.close()
    db = new Database(journalPath)

    const ack = new Promise<void>((resolve) => {
      markSent = resolve
    })
    const delivery = server.nextRequest(GROUP_SEND)
    const second = server.nextSocket()
    host = new DingTalkHostService(deps)
    await host.start()
    const restarted = await second
    expect((await delivery).body).toMatchObject({
      robotCode: 'app-fixture',
      openConversationId: 'group-conv',
      msgKey: 'sampleMarkdown',
      msgParam: '{"title":"Orca","text":"Answer from saved journal"}'
    })
    await ack
    await exchangeFrame(restarted, 'CALLBACK', ROBOT, 'redelivery', prompt)
    await expect.poll(() => JSON.parse(host.diagnosticsJson()).counters.duplicate).toBe(1)
    expect(admissions).toEqual(['Summarize the fixture'])
    expect(host.state()[0].ownerStaffId).toBe('owner')
    expect(host.diagnosticsJson()).not.toContain(pair ?? 'pair-code-absent')
  } finally {
    setup.stop()
    host.stop()
    db.close()
    _resetSecretStoreForTests()
    await server.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it('keeps fenced Markdown balanced without breaking Unicode while splitting a long line', () => {
  const content = '🚢'.repeat(35)
  const chunks = splitDingTalkMarkdown(`\`\`\`ts\n${content}\n\`\`\``, 64)
  expect(chunks.length).toBeGreaterThan(1)
  expect(
    chunks.every(
      (chunk) =>
        Buffer.byteLength(chunk) <= 64 && chunk.startsWith('```ts\n') && chunk.endsWith('\n```')
    )
  ).toBe(true)
  expect(chunks.map((chunk) => chunk.slice(6, -4)).join('')).toBe(content)
})
