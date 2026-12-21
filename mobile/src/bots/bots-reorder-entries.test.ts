import { expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import { BotGroupSchema } from '../../../src/shared/bots/bot-group-record-schema'
import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW
} from '../../../src/shared/bots/bot-sidebar-view'
import { botsReorderEntries } from './bots-reorder-entries'
import { phoneBotSchema } from './host-bots-operations'

const bot = (id: string, sidebarOrder: number, pinnedAt?: number) =>
  phoneBotSchema.parse({
    id,
    name: id,
    folder: id,
    folderWorkspaceId: id,
    agent: 'claude',
    paused: false,
    avatar: null,
    notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
    members: [],
    slack: null,
    linear: null,
    github: null,
    google: false,
    sidebarOrder,
    ...(pinnedAt === undefined ? {} : { pinnedAt })
  })

const group = (id: string, sidebarOrder: number, pinnedAt?: number) =>
  BotGroupSchema.parse({
    id,
    name: id,
    hostId: 'local',
    revision: 1,
    folder: id,
    folderWorkspaceId: id,
    createdAt: 1,
    members: [],
    replyMode: { kind: 'all' },
    sidebarOrder,
    ...(pinnedAt === undefined ? {} : { pinnedAt })
  })

it('lists the Reorder sheet as the desktop lists Manual: pinned bots and groups, then the rest', () => {
  const [late, pinnedBot, first] = [bot('late', 3), bot('pinned-bot', 2, 9), bot('first', 0)]
  const [room, pinnedRoom] = [group('room', 1), group('pinned-room', 4, 5)]
  const sheet = botsReorderEntries({ bots: [late, pinnedBot, first], groups: [room, pinnedRoom] })
  expect(sheet.map((entry) => entry.id)).toEqual([
    'pinned-bot',
    'pinned-room',
    'first',
    'room',
    'late'
  ])
  expect(sheet.map((entry) => entry.pinned)).toEqual([true, true, false, false, false])
  // The desktop arranges the same saved order.
  const saved = [
    { kind: 'bot' as const, bot: first },
    { kind: 'group' as const, group: room },
    { kind: 'bot' as const, bot: pinnedBot },
    { kind: 'bot' as const, bot: late },
    { kind: 'group' as const, group: pinnedRoom }
  ]
  const desktop = arrangeBotSidebarEntries(saved, DEFAULT_BOT_SIDEBAR_VIEW, () => ({
    signal: null,
    activityAt: 0,
    asleep: false
  }))
  expect(desktop.map((entry) => (entry.kind === 'bot' ? entry.bot : entry.group).id)).toEqual(
    sheet.map((entry) => entry.id)
  )
})
