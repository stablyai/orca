import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BotSchema } from '../../shared/bot-types'
import {
  B,
  C,
  AuthorityRuntime,
  authorityProfile,
  openAuthorityRuntime,
  root
} from '../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { withTestAgentSessionDatabase } from '../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { openTestAgentSessionRecordStoreSlot } from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { JournalSqlReaderPool } from '../native-chat/agent-session-journal/journal-sql-reader-pool'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from '../native-chat/agent-session-journal/database/journal-domain-migrations'
import { botItemMailId, sendBotItemMail } from '../runtime/rpc/methods/bots-items-mail'
import Database from '../sqlite/sync-database'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

describe('legacy item mail on a profile with an automatically retired chat', () => {
  it.each([
    { journalNewer: false, itemsNewer: false, preTombstoneHost: false },
    { journalNewer: false, itemsNewer: true, preTombstoneHost: false },
    { journalNewer: true, itemsNewer: false, preTombstoneHost: false },
    { journalNewer: true, itemsNewer: true, preTombstoneHost: false },
    { journalNewer: true, itemsNewer: true, preTombstoneHost: true }
  ])(
    'retains custody only when the old chat host is refused (versions: %j)',
    async ({ journalNewer, itemsNewer, preTombstoneHost }) => {
      const profile = await authorityProfile([C], { records: [B, C], visible: [C] })
      await withTestAgentSessionDatabase(root, (db) => {
        // The old journal reader ignores an additive retirement marker.
        db.prepare('INSERT INTO agent_session_store_meta (key, value) VALUES (?, ?)').run(
          'fixture.run-close',
          B
        )
        if (journalNewer) {
          db.pragma(`user_version = ${JOURNAL_DOMAIN_SCHEMA_VERSION + 1}`)
        }
      })
      const itemPath = join(root, 'bot-items.sqlite')
      const writableItems = BotItemsStore.open(itemPath)
      const { uid } = writableItems.add(
        {
          ownerBotId: 'seeded-bot',
          chatId: B,
          source: { kind: 'automation', title: null },
          title: 'Check the published result',
          status: 'done',
          links: []
        },
        { kind: 'bot', botId: 'seeded-bot', chatId: B }
      )
      writableItems.ownerComment(uid, 'Keep the result in this chat', { kind: 'owner' })
      writableItems.dispose()
      if (itemsNewer) {
        const versionSetter = new Database(itemPath)
        versionSetter.pragma(`user_version = ${BOT_ITEMS_MIGRATIONS.length + 1}`)
        versionSetter.close()
      }
      const runtime = new AuthorityRuntime(profile.profile)
      if (preTombstoneHost) {
        // This build installed its record store without the deleted-chat inventory read.
        const read = JournalSqlReaderPool.prototype.database
        vi.spyOn(JournalSqlReaderPool.prototype, 'database').mockImplementation(function (
          this: JournalSqlReaderPool,
          request
        ) {
          return request.kind === 'deleted-chats'
            ? Promise.resolve({ kind: 'deleted-chats', chats: [] })
            : read.call(this, request)
        })
      }
      const hostRefuses = journalNewer && !preTombstoneHost
      if (hostRefuses) {
        const ensure = runtime.ensureStructuredAgentSessionHost.bind(runtime)
        vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockImplementation(async () => {
          await openTestAgentSessionRecordStoreSlot({
            stateDirectory: root,
            hostId: 'local',
            legacySessionTabIds: runtime.capturedSelection(),
            logger: createStructuredAgentSessionLogger()
          })
          await ensure()
        })
      } else {
        const { store } = await openAuthorityRuntime(profile, runtime)
        expect(store.readOnly).toBe(journalNewer)
        expect(store.isSessionTabRetired(B)).toBe(true)
        expect(store.isSessionTabVisible(C)).toBe(true)
      }
      const bot = BotSchema.parse({
        id: 'seeded-bot',
        name: 'Builder',
        hostId: 'local',
        folder: 'builder',
        folderWorkspaceId: profile.folderId,
        chatSessionId: C,
        agent: 'claude',
        avatar: null,
        paused: false,
        notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
        members: [],
        slack: null,
        createdAt: 1,
        updatedAt: 1
      })
      vi.spyOn(runtime.bots, 'list').mockReturnValue([bot])
      const db = runtime.getOrchestrationDb()
      const items = BotItemsStore.open(itemPath)
      try {
        expect(items.readOnly).toBe(itemsNewer)
        const { mails } = items.owedMail(0)
        expect(mails).toHaveLength(1)
        const mail = mails[0]!
        expect(mail.chatId).toBe(B)
        const message = () => db.getMessageById(botItemMailId(mail.id))
        if (hostRefuses) {
          await expect(sendBotItemMail(runtime, mail)).rejects.toMatchObject({
            refusal: { code: 'agent_session_journal_unreadable' }
          })
          expect(getStructuredAgentSessionHost()).toBeNull()
          expect(message()).toBeUndefined()
          expect(items.owedMail(0).mails).toEqual([mail])
        } else {
          expect(await sendBotItemMail(runtime, mail)).toBe(true)
          expect(message()?.to_handle).toBe(`orca_session_id:${C}`)
        }
      } finally {
        items.dispose()
      }
    }
  )
})
