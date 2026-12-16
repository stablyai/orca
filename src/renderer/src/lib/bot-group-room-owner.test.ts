import { expect, it } from 'vitest'
import { findBotGroupRoom, type BotGroup } from '../../../shared/bots/bot-group'
import { stampBotGroupHost } from './bot-group-catalog-snapshot'

it('never routes a room or thread to a different computer with the same id', () => {
  const local: BotGroup = {
    id: 'reviews',
    hostId: 'local',
    name: 'Builds',
    revision: 1,
    createdAt: 1,
    folder: 'reviews',
    folderWorkspaceId: 'workspace',
    replyMode: { kind: 'mentions' },
    members: [{ botId: 'reviewer', sessionId: 'builds' }],
    threads: [{ id: 'pending', createdAt: 2, members: [] }]
  }
  const paired = stampBotGroupHost('runtime:studio', { ...local, name: 'Releases' })
  const groups = [local, paired]

  expect(findBotGroupRoom(groups, 'reviews', 'runtime:studio')).toEqual({
    group: paired,
    threadId: undefined
  })
  expect(findBotGroupRoom([paired, local], 'pending', 'local')).toEqual({
    group: local,
    threadId: 'pending'
  })
  expect(findBotGroupRoom(groups, 'pending')).toBeNull()
  expect(findBotGroupRoom([local], 'reviews', 'runtime:studio')).toBeNull()
  expect(findBotGroupRoom([local], 'reviews', null)).toBeNull()
  expect(findBotGroupRoom([paired], 'reviews')?.group.name).toBe('Releases')
})
