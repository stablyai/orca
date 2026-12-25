import { expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import { botHasSyncedConnector } from '../../../shared/bots/connectors/bot-synced-connector'
import { readHasSyncedBot, publishBots, publishBotNeedsYou } from './bot-catalog-snapshot'

vi.mock('../../../shared/bots/connectors/bot-synced-connector', { spy: true })

// #71760 (STA-30093): count notifications rescanned the entire list in the background gate.
it('skips connector checks on count changes and checks replacement lists', () => {
  const bot: Bot = {
    id: 'bot-1',
    name: 'Reviewer',
    hostId: 'local',
    folder: 'reviewer',
    folderWorkspaceId: 'fw-1',
    agent: 'claude',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  }
  publishBots([bot])
  expect(readHasSyncedBot()).toBe(false)
  vi.mocked(botHasSyncedConnector).mockClear()
  publishBotNeedsYou('local', { counts: { [bot.id]: 1 }, at: 1 })
  readHasSyncedBot()
  expect(botHasSyncedConnector).toHaveBeenCalledTimes(0)
  publishBots([{ ...bot, github: { ownerUserId: 'owner' } }])
  expect(readHasSyncedBot()).toBe(true)
  expect(botHasSyncedConnector).toHaveBeenCalledTimes(1)
  publishBots([bot])
  expect(readHasSyncedBot()).toBe(false)
})
