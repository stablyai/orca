import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  countBotTasksByStatus,
  dedupeAndSortBotTasks,
  filterBotTasks,
  groupBotTasks,
  INITIAL_BOT_TASKS_FILTER,
  type BotTaskEntry
} from './bot-tasks-filtering'

const BOT_LOCAL = makeTestBot({
  id: 'bot-local',
  name: 'Builder Bot',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folderWorkspaceId: 'ws-local',
  agent: 'codex',
  paused: false
})

const BOT_REMOTE = stampBotHost(
  'runtime:env-ha',
  makeTestBot({
    id: 'bot-ha',
    name: 'Home Ops',
    folderWorkspaceId: 'ws-ha',
    agent: 'claude',
    paused: false
  })
)

function makeItem(overrides: Partial<BotItem> & { uid: string; number: number }): BotItem {
  return {
    title: `Task ${overrides.number}`,
    description: null,
    doneMeans: null,
    status: 'working',
    version: 1,
    links: [],
    owner: { botId: BOT_LOCAL.id, name: BOT_LOCAL.name },
    chat: { id: 'chat-1', kind: 'home', title: 'Home Chat' },
    madeBy: null,
    people: [],
    question: null,
    closeNote: null,
    wait: null,
    lastEventId: 'e1',
    othersLastEventId: 'e1',
    snoozedUntil: null,
    lastActivityAt: 1000 * overrides.number,
    createdAt: 1000 * overrides.number,
    updatedAt: 1000 * overrides.number,
    closedAt: null,
    ...overrides
  }
}

function makeEntry(bot: Bot, hostLabel: string | null, item: BotItem): BotTaskEntry {
  return {
    key: `${bot.hostId}\0${item.uid}`,
    botKey: `${bot.hostId}\0${bot.id}`,
    bot,
    hostLabel,
    item
  }
}

describe('bot-tasks-filtering', () => {
  const now = 500_000
  const entries = dedupeAndSortBotTasks(
    [
      makeEntry(
        BOT_LOCAL,
        'Mac Studio',
        makeItem({ uid: 'u1', number: 1, status: 'needs_you', title: 'Approve deploy' })
      ),
      // Duplicate key should be dropped
      makeEntry(
        BOT_LOCAL,
        'Mac Studio',
        makeItem({ uid: 'u1', number: 1, status: 'needs_you', title: 'Approve deploy' })
      ),
      makeEntry(
        BOT_REMOTE,
        'orca-ha',
        makeItem({
          uid: 'u1',
          number: 7,
          status: 'working',
          title: 'Restart Zigbee bridge',
          description: 'Check USB dongle'
        })
      ),
      makeEntry(
        BOT_REMOTE,
        'orca-ha',
        makeItem({ uid: 'u3', number: 8, status: 'planned', title: 'Upgrade Home Assistant' })
      ),
      makeEntry(
        BOT_LOCAL,
        'Mac Studio',
        makeItem({ uid: 'u4', number: 4, status: 'done', title: 'Old shipped PR' })
      ),
      makeEntry(
        BOT_LOCAL,
        'Mac Studio',
        makeItem({
          uid: 'u5',
          number: 5,
          status: 'needs_you',
          title: 'Snoozed ask',
          snoozedUntil: now + 60_000
        })
      )
    ],
    now
  )

  it('deduplicates by hostId+uid while keeping identical uids on different machines', () => {
    expect(entries).toHaveLength(5)
    expect(entries.map((e) => `${e.bot.hostId}:${e.item.number}`)).toEqual([
      'runtime:env-ha:8',
      'runtime:env-ha:7',
      'local:5',
      'local:4',
      'local:1'
    ])
  })

  it('counts open, needs_you (excluding snoozed), working, planned, and closed accurately', () => {
    const counts = countBotTasksByStatus(entries, INITIAL_BOT_TASKS_FILTER, now)
    expect(counts).toEqual({
      open: 4,
      needs_you: 1,
      working: 1,
      waiting: 0,
      planned: 1,
      closed: 1
    })
  })

  it('filters by machine, bot, status, and instant search across title, #number, description, and host', () => {
    const haOnly = filterBotTasks(
      entries,
      { ...INITIAL_BOT_TASKS_FILTER, hostId: 'runtime:env-ha' },
      now
    )
    expect(haOnly.map((e) => e.item.number)).toEqual([8, 7])

    const byDesc = filterBotTasks(entries, { ...INITIAL_BOT_TASKS_FILTER, query: 'dongle' }, now)
    expect(byDesc.map((e) => e.item.number)).toEqual([7])

    const byNumber = filterBotTasks(entries, { ...INITIAL_BOT_TASKS_FILTER, query: '#1' }, now)
    expect(byNumber.map((e) => e.item.number)).toEqual([1])

    const closed = filterBotTasks(entries, { ...INITIAL_BOT_TASKS_FILTER, status: 'closed' }, now)
    expect(closed.map((e) => e.item.number)).toEqual([4])

    const grouped = groupBotTasks(filterBotTasks(entries, INITIAL_BOT_TASKS_FILTER, now), now)
    expect(grouped.needs_you.map((e) => e.item.number)).toEqual([1])
    expect(grouped.snoozed.map((e) => e.item.number)).toEqual([5])
  })
})
