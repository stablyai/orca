import { describe, expect, it } from 'vitest'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/sidebar/bot-sidebar-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { WorkspaceLineage } from '../../../src/shared/worktree/lineage-types'
import type { WorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import type { Translate } from '../i18n/mobile-i18n'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { buildHostBotSections, type HostBotListing } from './host-bot-sections'
import { hostBotTreeKey } from './chat-tree/bot-chat-tree-reads'
import { idleHomeRow } from '../../../src/shared/bots/chat-tree/bot-chat-tree-homes'
import { drawnHostBotSections } from './host-bots-cap'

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
  hideSleepingBots?: boolean
  linkedProjectOf?: number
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
    view: { ...DEFAULT_BOT_SIDEBAR_VIEW, hideSleepingBots: opts.hideSleepingBots ?? false },
    workspaceLineage,
    worktreeLineage: {}
  }
  const project = row('project', {
    worktreeInstanceId: 'sample-root',
    status: 'working',
    botOwner: { botId: 'former', installationId: 'sample', how: 'created', released: true }
  })
  const attached = opts.linkedProjectOf !== undefined
  const projectRows = attached
    ? [
        project,
        row('ordinary', { parentWorktreeId: 'project' }),
        row('released-lane', { parentWorktreeId: 'ordinary', botOwner: project.botOwner }),
        row('other-bot', {
          parentWorktreeId: 'project',
          botOwner: { botId: 'other', installationId: 'sample', how: 'created' }
        }),
        row('nested-under-other', { parentWorktreeId: 'other-bot' })
      ]
    : []
  const chat = {
    ...idleHomeRow('sample-chat'),
    title: 'Widget design',
    origin: 'side' as const,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
  return buildHostBotSections({
    rows: [...homes, ...worker, ...projectRows],
    listings: [listing],
    collapsedGroups: new Set(),
    repoHostIdByRepoId: new Map(),
    search: opts.search ?? '',
    drawRow: (r) => ({ row: r, view: {} }),
    pairedHostId: 'paired',
    chatTrees: new Map(
      attached
        ? [
            [
              hostBotTreeKey('local', `bot-${opts.linkedProjectOf}`),
              {
                chats: [chat],
                workspaceChats: { project: 'home' },
                workspaceChatsByHost: { 'local\0project': 'home' },
                workspaceLinks: [
                  { chatId: 'sample-chat', workspaceId: 'project', instanceId: 'sample-root' }
                ]
              }
            ]
          ]
        : []
    ),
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

describe('the phone Bots cap', () => {
  it('keeps a working linked project in the activity cap and in Projects', () => {
    const { capped, listedIdentities } = build({ count: 6, linkedProjectOf: 3 })
    expect(capped?.hidden).toBe(2)
    expect(listedIdentities.has('local|project')).toBe(false)
  })

  it('keeps a bot active in name search from its linked project without listing its chats', () => {
    const result = build({ count: 1, linkedProjectOf: 0, search: 'Bot 0', hideSleepingBots: true })
    const rows = result.sections.flatMap((section) => section.data)
    expect(rows.map(({ row, view }) => [row.displayName, view.botFacts?.foldLive])).toEqual([
      ['Bot 0', 'working']
    ])
  })

  it('shows only the permitted descendants beneath a chat-linked project', () => {
    const result = build({ count: 1, linkedProjectOf: 0 })
    expect(
      result.sections[0].data
        .filter((item) => item.view.botWorkspace)
        .map((item) => item.row.worktreeId)
    ).toEqual(['project', 'ordinary', 'released-lane'])
  })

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
})
