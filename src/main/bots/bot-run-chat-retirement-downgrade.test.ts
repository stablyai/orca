import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BotSchema } from '../../shared/bot-types'
import {
  B,
  C,
  authorityProfile,
  openAuthorityRuntime,
  root
} from '../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { withTestAgentSessionDatabase } from '../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from '../native-chat/agent-session-journal/database/journal-domain-migrations'
import { botItemMailId, sendBotItemMail } from '../runtime/rpc/methods/bots-items-mail'
import Database from '../sqlite/sync-database'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

describe('legacy item mail on a profile with an automatically retired chat', () => {
  it.each([
    { journalNewer: false, itemsNewer: false },
    { journalNewer: true, itemsNewer: false },
    { journalNewer: true, itemsNewer: true }
  ])('keeps the original route (versions: %j)', async ({ journalNewer, itemsNewer }) => {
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
    const rig = await openAuthorityRuntime(profile)
    const bot = BotSchema.parse({
      id: 'seeded-bot',
      name: 'Builder',
      hostId: 'local',
      folder: 'builder',
      folderWorkspaceId: rig.folderId,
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
    vi.spyOn(rig.runtime.bots, 'list').mockReturnValue([bot])
    const db = rig.runtime.getOrchestrationDb()
    const items = BotItemsStore.open(itemPath)
    try {
      expect(rig.store.readOnly).toBe(journalNewer)
      expect(items.readOnly).toBe(itemsNewer)
      expect(rig.store.isSessionTabRetired(B)).toBe(true)
      expect(rig.store.isSessionTabVisible(C)).toBe(true)
      const { mails } = items.owedMail(0)
      expect(mails).toHaveLength(1)
      const [mail] = mails
      expect(mail.chatId).toBe(B)
      await sendBotItemMail(rig.runtime, mail)
      expect(db.getMessageById(botItemMailId(mail.id))?.to_handle).toBeUndefined()
    } finally {
      items.dispose()
    }
  })
})
