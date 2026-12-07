import { describe, expect, it } from 'vitest'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/bot-sidebar-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { WorkspaceLineage } from '../../../src/shared/worktree/lineage-types'
import type { WorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import type { Translate } from '../i18n/mobile-i18n'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import type { DrawnBotEntry } from './host-bot-entries'
import type { MobileBotTreeUnit } from './host-bot-folder-rows'
import { buildHostBotSections, type HostBotListing } from './host-bot-sections'
import { capHostBotEntries, drawnHostBotSections } from './host-bots-cap'

const t: Translate = (_key, fallback) => fallback

function row(id: string, extra: Partial<Worktree> = {}): Worktree {
  const drawn: Worktree = {
    worktreeId: id,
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
    ...extra
  }
  return drawn
}

function lineage(child: string, parent: WorkspaceKey): WorkspaceLineage {
  return {
    childWorkspaceKey: `worktree:${child}`,
    parentWorkspaceKey: parent,
    origin: 'cli',
    capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
    createdAt: 1
  }
}

/** `count` bots in manual order; `working` bots' homes report a working agent. */
function build(opts: {
  count: number
  working?: number[]
  search?: string
  /** A worker workspace, working, under this bot (by index), listed only under it. */
  workingWorkerOf?: number
}) {
  const bots = Array.from({ length: opts.count }, (_, i) => ({
    id: `bot-${i}`,
    name: `Bot ${i}`,
    folderWorkspaceId: `home-${i}`,
    avatar: null,
    paused: false,
    chatSessionId: null
  }))
  const homes = bots.map((bot, i) =>
    row(`folder:${bot.folderWorkspaceId}`, {
      displayName: bot.name,
      workspaceKind: 'folder-workspace',
      botHome: true,
      ...(opts.working?.includes(i) ? { status: 'working' as const } : {})
    })
  )
  // An idle worker whose own child lane is working: Hide bot workspaces lists both under the bot alone.
  const worker =
    opts.workingWorkerOf === undefined
      ? []
      : [row('worker'), row('lane', { parentWorktreeId: 'worker', status: 'working' })]
  const workspaceLineage: Record<string, WorkspaceLineage> =
    opts.workingWorkerOf === undefined
      ? {}
      : { 'worktree:worker': lineage('worker', `folder:home-${opts.workingWorkerOf}`) }
  const listing: HostBotListing = {
    kind: 'listed',
    hostId: LOCAL_EXECUTION_HOST_ID,
    hostLabel: 'Mac',
    bots,
    hideBotCreated: true,
    view: DEFAULT_BOT_SIDEBAR_VIEW,
    workspaceLineage,
    worktreeLineage: {}
  }
  return buildHostBotSections({
    rows: [...homes, ...worker],
    listings: [listing],
    collapsedGroups: new Set(),
    repoHostIdByRepoId: new Map(),
    search: opts.search ?? '',
    drawRow: (r) => ({ row: r, view: {} }),
    pairedHostId: 'paired',
    chatTrees: new Map(),
    chatFolds: {},
    chatSteps: {},
    t
  })
}

function drawnNames(result: ReturnType<typeof build>, capBots = true): string[] {
  return drawnHostBotSections(result, capBots, false)[0].data.map(({ row, view }) =>
    view.botsShowMore ? `more:${view.botsShowMore.hidden}` : row.displayName
  )
}

function unit(
  key: string,
  opts: {
    kind?: MobileBotTreeUnit['kind']
    parentKeys?: readonly string[]
    needsYou?: boolean
    active?: boolean
  } = {}
): MobileBotTreeUnit {
  const drawn: DrawnBotEntry = {
    hostKey: `local/${key}`,
    entry: { kind: 'bot', id: key, bot: { name: key, paused: false } },
    items: [{ row: row(key, opts.active ? { isActive: true } : {}), view: {} }],
    activity: { signal: opts.needsYou === true ? 'attention' : null, activityAt: 0, asleep: false },
    live: false
  }
  return {
    key,
    kind: opts.kind ?? 'entry',
    depth: Math.max(0, (opts.parentKeys?.length ?? 0) - 1),
    parentKeys: opts.parentKeys ?? [],
    ...(opts.kind === 'entry' || opts.kind === undefined ? { drawn } : {}),
    items: drawn.items
  }
}

function capNames(units: readonly MobileBotTreeUnit[]): string[] {
  return capHostBotEntries(units, 0)!.data.map(({ row, view }) =>
    view.botsShowMore ? `more:${view.botsShowMore.hidden}` : row.displayName
  )
}

describe('the phone Bots cap', () => {
  it('lists three bots or fewer whole', () => {
    expect(build({ count: 3 }).capped).toBeUndefined()
    expect(drawnNames(build({ count: 3 }))).toEqual(['Bot 0', 'Bot 1', 'Bot 2'])
  })

  it('caps 30 idle bots at three and counts the rest', () => {
    expect(drawnNames(build({ count: 30 }))).toEqual(['Bot 0', 'Bot 1', 'Bot 2', 'more:27'])
  })

  it('never hides a working bot past the first three, in its place', () => {
    expect(drawnNames(build({ count: 30, working: [3, 20] }))).toEqual([
      'Bot 0',
      'Bot 1',
      'Bot 2',
      'Bot 3',
      'Bot 20',
      'more:25'
    ])
  })

  it('keeps a bot whose nested workspace is working, with that workspace under it', () => {
    const result = build({ count: 12, workingWorkerOf: 7 })
    expect(drawnNames(result)).toEqual([
      'Bot 0',
      'Bot 1',
      'Bot 2',
      'Bot 7',
      'worker',
      'lane',
      'more:8'
    ])
  })

  it('shows every search match', () => {
    const result = build({ count: 30, search: 'Bot 1' })
    expect(result.capped).toBeUndefined()
    expect(drawnNames(result)).toHaveLength(11)
  })

  it('lists every bot in a sidebar or wide layout', () => {
    expect(drawnNames(build({ count: 30 }), false)).toHaveLength(30)
  })

  it('keeps a prioritized tree unit and every parent required to reach it', () => {
    const units = [
      unit('a'),
      unit('b'),
      unit('c'),
      unit('folder', { kind: 'folder' }),
      unit('room', { kind: 'entry', parentKeys: ['folder'] }),
      unit('deep-active', {
        parentKeys: ['folder', 'room'],
        needsYou: true
      }),
      unit('hidden-1'),
      unit('hidden-2')
    ]
    expect(capNames(units)).toEqual(['a', 'b', 'c', 'folder', 'room', 'deep-active', 'more:2'])
  })

  it('shows the last unit instead of hiding exactly one', () => {
    expect(capHostBotEntries([unit('a'), unit('b'), unit('c'), unit('d')], 0)).toBeNull()
  })

  it('counts folders and members as units and reports the exact hidden count', () => {
    const units = [
      unit('a'),
      unit('folder', { kind: 'folder' }),
      unit('member', { kind: 'member', parentKeys: ['folder'] }),
      unit('d'),
      unit('e')
    ]
    expect(capNames(units)).toEqual(['a', 'folder', 'member', 'more:2'])
  })
})
