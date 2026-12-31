import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { makeTestBot } from '../core/bot.test-fixture'
import { syncDefaultBotHomePermissions } from './bot-home-permission-sync'

it('skips storage for pinned bots and reads group records once for Default bots', async () => {
  const db = new OrchestrationDb(':memory:')
  const io = countIo()
  try {
    db.botGroups.ensureBotGroupTables()
    const pinned = makeTestBot({ id: 'a', permissionMode: 'full-access', chatSessionId: null })
    const { permissionMode: _mode, ...free } = pinned
    let bots = [pinned]
    let opens = 0
    const runtime = {
      parts: {
        bots: { records: { list: () => bots, setHomePermissionFollowed: async () => {} } },
        host: {
          requireStore: () => ({ getSettings: () => ({}) })
        },
        orchestration: {
          getExistingOrchestrationDbForReceipts: () => {
            opens++
            return db
          }
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the permission sweep uses this runtime.
    const sweep = () =>
      syncDefaultBotHomePermissions(
        runtime as unknown as Parameters<typeof syncDefaultBotHomePermissions>[0]
      )
    io.spy('sql', db.db, 'prepare')
    // STA-31710 (#75711, fixed in #75763) probed pinned bots and decoded every group twice.
    await expectIoAtScale(
      (size) => {
        for (let i = 0; i < size; i++) {
          db.botGroups.records.putBotGroup({
            id: String(i),
            name: 'Room',
            hostId: 'local',
            folder: 'room',
            folderWorkspaceId: 'folder',
            revision: 1,
            createdAt: 1,
            replyMode: { kind: 'bot', botId: 'a' },
            members: [{ botId: 'a', sessionId: `bot-group-member-${i}` }]
          })
        }
      },
      async () => {
        bots = [pinned]
        await sweep()
        expect(opens).toBe(0)
        bots = [free]
        await sweep()
        expect(opens).toBe(1)
        opens = 0
      },
      { io, n: 10, ceiling: { fs: 0, rpc: 0, sql: 3 } }
    )
  } finally {
    io.restore()
    db.close()
  }
})
