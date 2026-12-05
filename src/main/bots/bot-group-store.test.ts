import { afterEach, describe, expect, it } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BotGroupStore } from './bot-group-store'

// A tear in one saved row must not cost every group its listing, its migration or its mail route.

const databases: OrchestrationDb[] = []
afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close()
  }
})

describe('a saved row that is not JSON', () => {
  it('is skipped: the groups beside it still list, and a torn latest drops only the preview until the next post', () => {
    const orchestration = new OrchestrationDb(':memory:')
    databases.push(orchestration)
    const { db } = orchestration
    const store = new BotGroupStore(db)
    db.prepare('INSERT INTO bot_groups(id, record) VALUES (?, ?)').run('torn', '{"id":')
    const group: BotGroup = {
      id: 'room-1',
      name: 'Release',
      hostId: 'local',
      revision: 1,
      folder: 'group-release',
      folderWorkspaceId: 'home-1',
      createdAt: 0,
      members: [],
      replyMode: { kind: 'all' }
    }
    store.put(group)
    db.prepare(
      'INSERT INTO bot_group_sidebar(group_id, sidebar_order, latest) VALUES (?, ?, ?)'
    ).run(group.id, 3, '{"text":')

    expect(store.list()).toEqual([group])
    expect(store.listing()).toEqual([{ ...group, sidebarOrder: 3 }])

    const latest = { authorName: null, text: 'hello', at: 2 }
    expect(store.setLatest(group.id, latest, { post: 2 })).toBe(true)
    expect(store.setLatest(group.id, { ...latest, text: 'older' }, { post: 1 })).toBe(false)
    expect(store.listing()).toEqual([{ ...group, sidebarOrder: 3, latest }])
  })
})
