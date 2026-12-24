import { describe, expect, it } from 'vitest'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { Translate } from '../i18n/mobile-i18n'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { buildHostBotSections, type HostBotListing } from './host-bot-sections'
import { orderHomeBotRows } from '../home/bots/home-bot-desktop-order'
import type { HomeBotRow } from '../home/bots/home-bot-rows'

const t: Translate = (_key, fallback) => fallback

const home = (id: string, lastActivityAt: number, extra: Partial<Worktree> = {}): Worktree => ({
  worktreeId: `folder:${id}`,
  repoId: 'repo',
  repo: 'repo',
  branch: id,
  displayName: id,
  path: `/r/${id}`,
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unread: false,
  isPinned: false,
  linkedPR: null,
  workspaceKind: 'folder-workspace',
  botHome: true,
  lastActivityAt,
  ...extra
})

const listed = (
  hostId: ExecutionHostId,
  names: string[],
  extra: Partial<Extract<HostBotListing, { kind: 'listed' }>> = {}
): HostBotListing => ({
  kind: 'listed',
  hostId,
  hostLabel: hostId,
  bots: names.map((name) => ({
    id: name,
    name,
    folderWorkspaceId: name,
    avatar: null,
    paused: false,
    chatSessionId: null
  })),
  hideBotCreated: true,
  view: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'smart' },
  workspaceLineage: {},
  worktreeLineage: {},
  ...extra
})

describe('Agent Activity on a paired phone', () => {
  it('ranks Needs you, unread, then working above a newer idle bot; a down host ranks as idle', () => {
    const result = buildHostBotSections({
      rows: [
        home('idle', 900),
        home('down', 800, { repoId: 'away-repo', status: 'permission' }),
        home('working', 700, { status: 'working' }),
        home('unread', 500, { unread: true }),
        home('items', 100)
      ],
      listings: [
        listed(LOCAL_EXECUTION_HOST_ID, ['idle', 'working', 'unread', 'items'], {
          needsYou: { items: 1 }
        }),
        listed('runtime:away', ['down'], { offline: 'offline' })
      ],
      collapsedGroups: new Set(),
      repoHostIdByRepoId: new Map([['away-repo', 'runtime:away']]),
      search: '',
      drawRow: (row) => ({ row, view: {} }),
      pairedHostId: 'paired',
      chatTrees: new Map(),
      chatFolds: {},
      chatSteps: {},
      t
    })
    expect(result.sections[0].data.map(({ row }) => row.displayName)).toEqual([
      'items',
      'unread',
      'working',
      'idle',
      'down'
    ])
  })
})

describe('Home bots in the desktop order', () => {
  const bot = (
    key: string,
    computerKey: string,
    extra: { name?: string; sidebarOrder?: number; createdAt?: number; needsYou?: number } = {}
  ): HomeBotRow =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture fills only the fields the ordering reads
    ({
      kind: 'bot',
      key,
      computerKey,
      placeKey: computerKey,
      pairedHostId: computerKey,
      executionHost: LOCAL_EXECUTION_HOST_ID,
      hostLabel: computerKey,
      title: extra.name ?? key,
      preview: '',
      age: null,
      unread: false,
      needsYou: extra.needsYou ?? 0,
      activityAt: 0,
      dot: null,
      line: null,
      asking: false,
      bot: {
        id: key,
        name: extra.name ?? key,
        paused: false,
        createdAt: extra.createdAt ?? 0,
        sidebarOrder: extra.sidebarOrder
      }
    }) as unknown as HomeBotRow

  const keysOf = (rows: readonly HomeBotRow[]) => rows.map((row) => row.key)

  it('keeps a computer’s saved order, and follows a reorder made on that computer', () => {
    const rows = [
      bot('a', 'c1', { sidebarOrder: 2, needsYou: 0 }),
      bot('b', 'c1', { sidebarOrder: 0, needsYou: 1 }),
      bot('c', 'c1', { sidebarOrder: 1 })
    ]
    expect(keysOf(orderHomeBotRows(rows, 'manual', ['c1'], () => undefined))).toEqual([
      'b',
      'c',
      'a'
    ])
    const moved = [
      bot('a', 'c1', { sidebarOrder: 0 }),
      bot('b', 'c1', { sidebarOrder: 2, needsYou: 1 }),
      bot('c', 'c1', { sidebarOrder: 1 })
    ]
    expect(keysOf(orderHomeBotRows(moved, 'manual', ['c1'], () => undefined))).toEqual([
      'a',
      'c',
      'b'
    ])
  })

  it('lists each computer in Home’s order, with its own Sort by', () => {
    const rows = [
      bot('z', 'c2', { name: 'beta', sidebarOrder: 0 }),
      bot('y', 'c1', { name: 'Zed', sidebarOrder: 1 }),
      bot('x', 'c1', { name: 'alpha', sidebarOrder: 0 }),
      bot('w', 'c3', { sidebarOrder: 0, createdAt: 5 }),
      bot('v', 'c3', { sidebarOrder: undefined, createdAt: 9 })
    ]
    const sortByOf = (key: string) => (key === 'c1' ? ('name' as const) : undefined)
    expect(keysOf(orderHomeBotRows(rows, 'computer', ['c1', 'c2', 'c3'], sortByOf))).toEqual([
      'x',
      'y',
      'z',
      'v',
      'w'
    ])
  })

  it('puts Needs you first across computers in Agent Activity, and leaves Recent untouched', () => {
    const rows = [bot('a', 'c1', { needsYou: 0 }), bot('b', 'c2', { needsYou: 2 })]
    expect(keysOf(orderHomeBotRows(rows, 'smart', ['c1', 'c2'], () => undefined))).toEqual([
      'b',
      'a'
    ])
    expect(orderHomeBotRows(rows, 'recent', ['c1', 'c2'], () => undefined)).toBe(rows)
  })
})
