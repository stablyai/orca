import { expect, it } from 'vitest'
import type { BotGroup } from '../../../shared/bots/bot-group'
import { botGroupRoomRowSourceCwd, placeBotGroupRoomRows } from './bot-group-room-history'

const MEMBER = 'bot-group-member-researcher'

const group: BotGroup = {
  id: 'group',
  name: 'Release crew',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'release-crew',
  folderWorkspaceId: 'workspace',
  replyMode: { kind: 'mentions' },
  members: [{ botId: 'researcher', sessionId: MEMBER }]
}

it("keeps a member row's own folder for bookmarks while the row shows the group's home", () => {
  const member = {
    cwd: '/bots/researcher',
    structuredSession: { sessionId: MEMBER, workspaceId: 'workspace' }
  }
  const solo = { cwd: '/repos/app', structuredSession: undefined }
  const [placed, unplaced] = placeBotGroupRoomRows([member, solo], [group], () => '/groups/crew')

  expect(placed.cwd).toBe('/groups/crew')
  expect(botGroupRoomRowSourceCwd(placed)).toBe('/bots/researcher')
  expect(botGroupRoomRowSourceCwd(unplaced)).toBe('/repos/app')
})
