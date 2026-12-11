import { describe, expect, it } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import { BotGroupSchema } from '../../shared/bots/bot-group-schema'
import Database from '../sqlite/sync-database'
import { BotGroupStore } from './bot-group-store'

const GROUP: BotGroup = {
  id: 'group-1',
  name: 'Crew',
  hostId: 'local',
  revision: 1,
  folder: 'group-crew',
  folderWorkspaceId: 'home-1',
  createdAt: 1,
  members: [],
  replyMode: { kind: 'mentions' }
}

describe('a group’s pin, kept beside its record', () => {
  it('adds its column to a sidebar table an older build made, whose rows list unpinned', () => {
    const db = new Database(':memory:')
    db.exec(
      'CREATE TABLE bot_group_sidebar (group_id TEXT PRIMARY KEY, sidebar_order INTEGER, latest TEXT)'
    )
    db.prepare('INSERT INTO bot_group_sidebar(group_id, sidebar_order) VALUES (?, ?)').run(
      GROUP.id,
      3
    )
    const store = new BotGroupStore(db)
    store.put(GROUP)
    expect(store.listing()[0]).toMatchObject({ sidebarOrder: 3 })
    expect(store.listing()[0]!.pinnedAt).toBeUndefined()

    store.setPinnedAt(GROUP.id, 9)
    // A record written back from a listing carries the pin; the row stays the one that says it.
    store.put({ ...GROUP, revision: 2, pinnedAt: 9 })
    const listed = BotGroupSchema.parse(JSON.parse(JSON.stringify(store.listing()[0])))
    expect(listed).toMatchObject({ sidebarOrder: 3, pinnedAt: 9 })
    // What an older build reads keeps working past the new column.
    expect(
      db.prepare('SELECT group_id, sidebar_order, latest FROM bot_group_sidebar').all()
    ).toEqual([{ group_id: GROUP.id, sidebar_order: 3, latest: null }])

    store.setPinnedAt(GROUP.id, null)
    expect(new BotGroupStore(db).listing()[0]!.pinnedAt).toBeUndefined()
    db.close()
  })
})
