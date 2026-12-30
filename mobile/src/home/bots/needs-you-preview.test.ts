import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { phoneBotSchema } from '../../bots/core/host-bots-operations'
import { feedAskRows } from '../feed-ask-rows'
import type { FeedAsk } from '../use-feed-asks'
import type { HomeBotFolder } from './home-bot-folders'
import type { HomeBotPlaces } from './home-bot-pins'
import type { HomeBotRow } from './home-bot-rows'
import type { HomeBotAskLine } from './MobileHomeBotListRow'
import {
  NEEDS_YOU_PREVIEW_CAP,
  collectUnpinnedAskingBots,
  filterNeedsYouRows,
  needsYouPreviewRows,
  needsYouReturnFocusTarget
} from './needs-you-preview'

function botRow(id: string, title: string, hostLabel = 'Studio Mac'): HomeBotRow {
  return {
    kind: 'shared',
    key: `bot:${id}`,
    placeKey: 'place-1',
    computerKey: 'host-1',
    pairedHostId: 'host-1',
    executionHost: LOCAL_EXECUTION_HOST_ID,
    hostLabel,
    title,
    preview: 'Idle',
    age: '1m',
    unread: false,
    needsYou: 0,
    activityAt: 1000,
    environmentId: `env-${id}`,
    avatar: { kind: 'text', text: title.slice(0, 2) },
    dot: null
  }
}

function askLine(text: string, more = 0, age = '2m'): HomeBotAskLine {
  return { text, more, age, onPress: () => {} }
}

const NO_PLACES: HomeBotPlaces = new Map()
const NO_FOLDERS: readonly HomeBotFolder[] = []

describe('Mobile Bots Needs you preview cap', () => {
  it('leaves 0, 1, and 3 asking bots unchanged without View all', () => {
    for (const count of [0, 1, 3]) {
      const rows = Array.from({ length: count }, (_, i) => botRow(`b${i}`, `Bot ${i}`))
      const preview = needsYouPreviewRows(rows)
      expect(preview.hasMore).toBe(false)
      expect(preview.visible).toEqual(rows)
    }
  })

  it('caps 4, typical (6), 20+ (25), and 100+ (120) asking bots to first 3 in order', () => {
    for (const count of [4, 6, 25, 120]) {
      const rows = Array.from({ length: count }, (_, i) => botRow(`b${i}`, `Bot ${i}`))
      const preview = needsYouPreviewRows(rows)
      expect(preview.hasMore).toBe(true)
      expect(preview.visible).toHaveLength(NEEDS_YOU_PREVIEW_CAP)
      expect(preview.visible.map((row) => row.key)).toEqual(['bot:b0', 'bot:b1', 'bot:b2'])
    }
  })

  it('preserves newest-ask-first order and excludes pinned asks from Needs you total', () => {
    const rows = [
      botRow('a', 'Alpha'),
      botRow('b', 'Bravo'),
      botRow('c', 'Charlie'),
      botRow('d', 'Delta'),
      botRow('e', 'Echo')
    ]
    const asks = new Map<string, HomeBotAskLine>([
      ['bot:d', askLine('Approve deploy?', 2)],
      ['bot:b', askLine('Run migration?', 0)],
      ['bot:e', askLine('Pick schema?', 1)],
      ['bot:a', askLine('Confirm token?', 3)],
      ['bot:c', askLine('Check PR?', 0)]
    ])
    const places: HomeBotPlaces = new Map([['bot:b', { position: 1, count: 1 }]])
    const totalAsks = [...asks.values()].reduce((sum, ask) => sum + 1 + ask.more, 0)

    const { asking, pinnedAsks } = collectUnpinnedAskingBots(rows, asks, places)

    expect(asking.map((row) => row.key)).toEqual(['bot:d', 'bot:e', 'bot:a', 'bot:c'])
    expect(pinnedAsks).toBe(1)
    expect(totalAsks - pinnedAsks).toBe(10)
    const preview = needsYouPreviewRows(asking)
    expect(preview.hasMore).toBe(true)
    expect(preview.visible.map((row) => row.key)).toEqual(['bot:d', 'bot:e', 'bot:a'])
  })

  it('scopes full-list search to asking bots by name, host, ask line, or folder', () => {
    const asking = [
      botRow('1', 'Release Bot', 'Mac Studio'),
      botRow('2', 'Design QA', 'Omarchy'),
      botRow('3', 'Docs Helper', 'Mac Studio'),
      botRow('4', 'Café Release Manager', 'Zürich Build')
    ]
    const asks = new Map<string, HomeBotAskLine>([
      ['bot:1', askLine('Ready to tag v2.4?')],
      ['bot:2', askLine('Check dark contrast')],
      ['bot:3', askLine('Publish release notes')],
      ['bot:4', askLine('Approve résumé deployment?')]
    ])
    const folders: HomeBotFolder[] = [
      {
        id: 'folder-1',
        name: 'Platform Ops',
        folded: false,
        keys: ['bot:2'],
        pinKey: 'folder:1',
        hostLabel: 'Omarchy'
      }
    ]

    const keys = (q: string) => filterNeedsYouRows(asking, asks, q, folders).map((r) => r.key)
    expect(filterNeedsYouRows(asking, asks, '   ', folders)).toBe(asking)
    expect(keys('contrast')).toEqual(['bot:2'])
    expect(keys('omarchy')).toEqual(['bot:2'])
    expect(keys('platform')).toEqual(['bot:2'])
    expect(keys('release')).toEqual(['bot:1', 'bot:3', 'bot:4'])
    expect(keys('cafe')).toEqual(['bot:4'])
    expect(keys('rel man')).toEqual(['bot:4'])
    expect(keys('zur bui')).toEqual(['bot:4'])
    expect(keys('plat ops')).toEqual(['bot:2'])
    expect(keys('res dep')).toEqual(['bot:4'])
    expect(filterNeedsYouRows(asking, asks, 'nonexistent', NO_FOLDERS)).toEqual([])
  })

  it('keeps same-ID bots on two computers separate when grouping chat asks', () => {
    const localBot = (host: string, name: string): HomeBotRow => ({
      ...botRow(host, name),
      kind: 'bot',
      key: `${host}\nlocal\nbot:shared-id`,
      placeKey: `${host}\nlocal`,
      computerKey: `${host}\nlocal`,
      pairedHostId: host,
      bot: phoneBotSchema.parse({
        id: 'shared-id',
        name,
        folder: 'shared-id',
        folderWorkspaceId: 'bot-home',
        agent: 'claude',
        avatar: null,
        paused: false,
        notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
        members: [],
        slack: null
      }),
      line: null,
      asking: true
    })
    const ask = (host: string, paneKey: string, at: number): FeedAsk => ({
      kind: 'agent',
      key: paneKey,
      at,
      ask: 'Approve the change?',
      row: {
        key: paneKey,
        hostId: host,
        title: 'Home Chat',
        entry: {
          worktreeId: 'bot-home',
          workspaceName: 'Bot',
          repo: '',
          branch: '',
          bot: { id: 'shared-id', name: 'Bot', avatar: null, chatSessionId: null },
          agent: {
            paneKey,
            parentPaneKey: null,
            state: 'waiting',
            agentType: 'claude',
            prompt: '',
            taskTitle: null,
            displayName: null,
            lastAssistantMessage: null,
            toolName: null,
            toolInput: null,
            interrupted: false,
            stateStartedAt: at,
            updatedAt: at
          }
        },
        forked: false,
        dotState: 'waiting',
        timeAt: at,
        stale: false,
        offline: false,
        clearable: false,
        depth: 0,
        workers: []
      }
    })

    const rows = feedAskRows(
      [
        ask('laptop', 'laptop-chat', 3),
        ask('laptop', 'laptop-other-chat', 2),
        ask('desktop', 'desktop-chat', 1)
      ],
      [localBot('laptop', 'Release bot'), localBot('desktop', 'Docs bot')]
    )

    expect(
      rows.map((row) => row.kind === 'bot' && [row.bot.pairedHostId, row.first.key, row.more])
    ).toEqual([
      ['laptop', 'laptop-chat', 1],
      ['desktop', 'desktop-chat', 0]
    ])
  })

  it('restores return focus cleanly across live 4 -> 3 -> 1 -> 0 transitions', () => {
    expect(needsYouReturnFocusTarget(4, true)).toBe('viewAll')
    expect(needsYouReturnFocusTarget(3, true)).toBe('needsYouHeading')
    expect(needsYouReturnFocusTarget(1, true)).toBe('needsYouHeading')
    expect(needsYouReturnFocusTarget(0, true)).toBe('allBotsHeading')
    expect(needsYouReturnFocusTarget(0, false)).toBe('tabHeader')
  })

  it('handles empty asks safely', () => {
    const { asking, pinnedAsks } = collectUnpinnedAskingBots(
      [botRow('a', 'Alpha')],
      new Map(),
      NO_PLACES
    )
    expect(asking).toEqual([])
    expect(pinnedAsks).toBe(0)
  })
})
