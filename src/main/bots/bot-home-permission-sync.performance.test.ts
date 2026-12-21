import { expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { makeTestBot } from './bot.test-fixture'
import { syncDefaultBotHomePermissions } from './bot-home-permission-sync'

it('skips storage for pinned bots and reads group records once for Default bots', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    db.ensureBotGroupTables()
    db.putBotGroup({
      id: 'room',
      name: 'Room',
      hostId: 'local',
      folder: 'room',
      folderWorkspaceId: 'folder',
      revision: 1,
      createdAt: 1,
      replyMode: { kind: 'bot', botId: 'a' },
      members: [{ botId: 'a', sessionId: 'bot-group-member-a' }]
    })
    const pinned = makeTestBot({ id: 'a', permissionMode: 'full-access', chatSessionId: null })
    const { permissionMode: _mode, ...free } = pinned
    let bots = [pinned]
    let opens = 0
    const runtime = {
      bots: { list: () => bots, setHomePermissionFollowed: async () => {} },
      requireStore: () => ({ getSettings: () => ({}) }),
      getExistingOrchestrationDbForReceipts: () => {
        opens++
        return db
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the permission sweep uses this runtime.
    const sweep = () =>
      syncDefaultBotHomePermissions(
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
    const queries = vi.spyOn(db.db, 'prepare')
    await sweep()
    expect(opens).toBe(0)
    bots = [free]
    await sweep()
    expect(
      queries.mock.calls.filter(([sql]) => /select .*record from bot_groups/i.test(sql))
    ).toHaveLength(1)
  } finally {
    db.close()
  }
})
