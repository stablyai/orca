import { describe, expect, it } from 'vitest'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import type { Translate } from '../i18n/mobile-i18n'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { buildHostBotSections, type HostBotListing } from './host-bot-sections'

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
  it('ranks Needs you, then working, then recency (stale unread never outranks working or newer idle); a down host ranks as idle', () => {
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
      'working',
      'idle',
      'down',
      'unread'
    ])
  })
})
