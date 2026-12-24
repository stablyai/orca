import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { orderHomeBotRows, type HomeBotsOrderSource } from './home-bot-desktop-order'
import type { HomeBotFolder, HomeBotRootItem } from './home-bot-folders'
import type { HomeBotRow } from './home-bot-row-views'

const base = {
  placeKey: 'p1',
  computerKey: 'p1',
  pairedHostId: 'p1',
  executionHost: LOCAL_EXECUTION_HOST_ID,
  hostLabel: 'Desk',
  title: '',
  preview: '',
  age: null,
  unread: false,
  needsYou: 0,
  activityAt: 0,
  dot: null,
  line: null,
  asking: false
}

const bot = (key: string, extra: { computerKey?: string; pairedHostId?: string } = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixtures carry only the fields orderHomeBotRows reads
  ({
    ...base,
    kind: 'bot',
    key,
    ...extra,
    bot: { id: key, name: key, paused: false, createdAt: 0, sidebarOrder: 0 }
  }) as unknown as HomeBotRow

const group = (key: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixtures carry only the fields orderHomeBotRows reads
  ({
    ...base,
    kind: 'group',
    key,
    group: { id: key, name: key, sidebarOrder: 0, createdAt: 0 },
    faces: [],
    dot: null
  }) as unknown as HomeBotRow

const folder: HomeBotFolder = {
  id: 'p1/f1',
  name: 'Work',
  folded: false,
  keys: ['bot-b', 'bot-a'],
  hostLabel: 'Desk',
  pairedHostId: 'p1'
}

describe('Home bots in the desktop order', () => {
  it('lists a computer’s folder first, then its root order, then a relayed server’s bot', () => {
    const rows = [
      bot('bot-a'),
      bot('bot-b'),
      bot('bot-c'),
      group('grp-1'),
      bot('srv-x', { computerKey: 'srv', pairedHostId: 'p1' })
    ]
    const roots = new Map<string, readonly HomeBotRootItem[]>([
      ['p1', [{ folder: 'p1/f1' }, { key: 'grp-1' }, { key: 'bot-c' }]]
    ])
    const source: HomeBotsOrderSource = {
      computers: ['p1'],
      folders: [folder],
      roots,
      sortByOf: () => 'manual'
    }
    const keys = orderHomeBotRows(rows, 'manual', source).map((row) => row.key)
    expect(keys).toEqual(['bot-b', 'bot-a', 'grp-1', 'bot-c', 'srv-x'])
  })
})
