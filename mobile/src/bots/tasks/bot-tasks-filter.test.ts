import { describe, expect, it } from 'vitest'
import { makeTestBotItem } from '../../../../src/shared/bots/bot-item.test-fixture'
import { makeTestBot } from '../../../../src/shared/bots/bot.test-fixture'
import type { BotItem, BotItemStatus } from '../../../../src/shared/bots/bot-items'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { phoneBotSchema } from '../host-bots-operations'
import { hostBotsKey } from '../host-bots-read'
import type { MobileBotTarget } from './all-mobile-bot-targets'
import {
  botTaskCompositeKey,
  filterAndGroupBotTasks,
  type BotTaskRowEntry
} from './bot-tasks-filter'

const NOW = 1_700_000_000_000

function makeTarget(
  pairedHostId: string,
  executionHost: ExecutionHostId,
  hostName: string,
  botId: string,
  botName: string
): MobileBotTarget {
  const hostKey = hostBotsKey(pairedHostId, executionHost)
  return {
    key: `${pairedHostId}\n${executionHost}\n${botId}`,
    hostKey,
    pairedHostId,
    executionHost,
    hostName,
    bot: phoneBotSchema.parse(
      makeTestBot({
        id: botId,
        name: botName,
        folder: `/bots/${botId}`,
        folderWorkspaceId: `ws-${botId}`,
        avatar: null,
        paused: false,
        agent: 'claude',
        updatedAt: NOW
      })
    ),
    client: null,
    online: true,
    needsYou: 0
  }
}

function makeItem(overrides: {
  uid: string
  number: number
  title: string
  status: BotItemStatus
  botId: string
  botName: string
  links?: BotItem['links']
}): BotItem {
  return makeTestBotItem(overrides.number, {
    uid: overrides.uid,
    owner: { botId: overrides.botId, name: overrides.botName },
    title: overrides.title,
    description: null,
    doneMeans: null,
    status: overrides.status,
    question: null,
    wait: null,
    closeNote: null,
    version: 1,
    lastEventId: '1',
    othersLastEventId: '1',
    snoozedUntil: null,
    chat: { id: 'home', kind: 'home', title: null },
    links: overrides.links ?? [],
    lastActivityAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    closedAt: overrides.status === 'done' || overrides.status === 'canceled' ? NOW : null
  })
}

describe('filterAndGroupBotTasks', () => {
  const studioTarget = makeTarget(
    'host-studio',
    LOCAL_EXECUTION_HOST_ID,
    'Mac Studio',
    'bot-studio',
    'Orchestrator'
  )
  const haTarget = makeTarget(
    'host-studio',
    'runtime:orca-ha',
    'orca-ha',
    'bot-ha',
    'Home Assistant'
  )

  const entries: BotTaskRowEntry[] = [
    {
      compositeKey: botTaskCompositeKey(studioTarget.hostKey, 'uid-shared'),
      target: studioTarget,
      unseen: true,
      item: makeItem({
        uid: 'uid-shared',
        number: 12,
        title: 'Review mobile bot tasks PR',
        status: 'needs_you',
        botId: 'bot-studio',
        botName: 'Orchestrator'
      })
    },
    {
      compositeKey: botTaskCompositeKey(haTarget.hostKey, 'uid-shared'),
      target: haTarget,
      unseen: false,
      item: makeItem({
        uid: 'uid-shared',
        number: 4,
        title: 'Restart zigbee bridge',
        status: 'working',
        botId: 'bot-ha',
        botName: 'Home Assistant'
      })
    },
    {
      compositeKey: botTaskCompositeKey(haTarget.hostKey, 'uid-planned'),
      target: haTarget,
      unseen: false,
      item: makeItem({
        uid: 'uid-planned',
        number: 5,
        title: 'Backup automation YAML',
        status: 'planned',
        botId: 'bot-ha',
        botName: 'Home Assistant'
      })
    },
    {
      compositeKey: botTaskCompositeKey(studioTarget.hostKey, 'uid-done'),
      target: studioTarget,
      unseen: false,
      item: makeItem({
        uid: 'uid-done',
        number: 9,
        title: 'Ship Slice 1 RPCs',
        status: 'done',
        botId: 'bot-studio',
        botName: 'Orchestrator'
      })
    }
  ]

  it('keeps items with identical uids on different machines distinct under all_open', () => {
    const res = filterAndGroupBotTasks({
      entries,
      criteria: { status: 'all_open', botKey: null, hostKey: null, query: '' },
      now: NOW
    })

    expect(res.totalShown).toBe(3)
    expect(res.needsYouCount).toBe(1)
    expect(res.groups.needs_you.map((e) => e.item.title)).toEqual(['Review mobile bot tasks PR'])
    expect(res.groups.working.map((e) => e.item.title)).toEqual(['Restart zigbee bridge'])
    expect(res.groups.planned.map((e) => e.item.title)).toEqual(['Backup automation YAML'])
    expect(res.visibleGroupIds).not.toContain('closed')
  })

  it('filters by machine, bot, status pill, and search query across title, #number, bot, and host', () => {
    const byMachine = filterAndGroupBotTasks({
      entries,
      criteria: { status: 'all_open', botKey: null, hostKey: haTarget.hostKey, query: '' },
      now: NOW
    })
    expect(byMachine.totalShown).toBe(2)

    const bySearchHost = filterAndGroupBotTasks({
      entries,
      criteria: { status: 'all_open', botKey: null, hostKey: null, query: 'orca-ha' },
      now: NOW
    })
    expect(bySearchHost.totalShown).toBe(2)

    const bySearchNumber = filterAndGroupBotTasks({
      entries,
      criteria: { status: 'all_open', botKey: null, hostKey: null, query: '#12' },
      now: NOW
    })
    expect(bySearchNumber.totalShown).toBe(1)
    expect(bySearchNumber.groups.needs_you[0]?.item.number).toBe(12)

    const closedOnly = filterAndGroupBotTasks({
      entries,
      criteria: { status: 'closed', botKey: null, hostKey: null, query: '' },
      now: NOW
    })
    expect(closedOnly.totalShown).toBe(1)
    expect(closedOnly.groups.closed[0]?.item.title).toBe('Ship Slice 1 RPCs')
    // Needs-you count stays accurate even while viewing Closed tab.
    expect(closedOnly.needsYouCount).toBe(1)
  })
})
