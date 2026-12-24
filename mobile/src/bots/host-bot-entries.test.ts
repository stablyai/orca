// Out of a chat with no tab, the phone moves its reader's live workers and hand-attached rows into Home Chat.
import { describe, expect, it } from 'vitest'
import { botChatFoldKey, type BotChatTreeChat } from '../../../src/shared/bots/bot-chat-tree'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/bot-sidebar-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { workspaceKeyOfRow } from '../../../src/shared/workspace/identity/workspace-scope'
import type { WorkspaceLineage } from '../../../src/shared/worktree/lineage-types'
import type { Translate } from '../i18n/mobile-i18n'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { hostBotTreeKey } from './bot-chat-tree-reads'
import { buildHostBotSections, isProjectListRow, type HostBotListing } from './host-bot-sections'
import { hostBotsKey } from './host-bots-read'
import { drawnHostBotSections } from './host-bots-cap'

const t: Translate = (_key, fallback) => fallback

function row(id: string, extra: Partial<Worktree> = {}): Worktree {
  return {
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
}

function chat(chatId: string, origin: 'home' | 'side', tab: boolean): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin,
    live: 'idle',
    lastActiveAt: 1,
    unread: false,
    closed: false,
    tab,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
}

const WORKERS = ['mine-live', 'mine-idle', 'theirs-live']
const WORKSPACES = [...WORKERS, 'attached-idle']

function drawn(): string[] {
  const home = row('folder:home', {
    displayName: 'Bot',
    workspaceKind: 'folder-workspace',
    botHome: true
  })
  const workspaces = WORKSPACES.map((id) =>
    row(id, {
      status: id.endsWith('live') ? 'working' : undefined,
      botOwner: WORKERS.includes(id)
        ? { installationId: 'inst', botId: 'bot', how: 'created' }
        : undefined
    })
  )
  const workspaceLineage: Record<string, WorkspaceLineage> = Object.fromEntries(
    WORKSPACES.map((id) => [
      `worktree:${id}`,
      {
        childWorkspaceKey: `worktree:${id}`,
        parentWorkspaceKey: 'folder:home',
        origin: 'cli',
        capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
        createdAt: 1
      }
    ])
  )
  const listing: HostBotListing = {
    kind: 'listed',
    hostId: LOCAL_EXECUTION_HOST_ID,
    hostLabel: 'Mac',
    bots: [
      {
        id: 'bot',
        name: 'Bot',
        folderWorkspaceId: 'home',
        avatar: null,
        paused: false,
        chatSessionId: null
      }
    ],
    hideBotCreated: true,
    view: DEFAULT_BOT_SIDEBAR_VIEW,
    workspaceLineage,
    worktreeLineage: {},
    othersWork: {
      bot: {
        chatIds: [],
        paneKeys: [],
        dispatchIds: [],
        workspaces: [{ key: workspaceKeyOfRow('theirs-live') }],
        automationIds: []
      }
    }
  }
  const result = buildHostBotSections({
    rows: [home, ...workspaces],
    listings: [listing],
    collapsedGroups: new Set(),
    repoHostIdByRepoId: new Map(),
    search: '',
    drawRow: (r) => ({ row: r, view: {} }),
    pairedHostId: 'paired',
    chatTrees: new Map([
      [
        hostBotTreeKey(LOCAL_EXECUTION_HOST_ID, 'bot'),
        {
          chats: [chat('home', 'home', true), chat('source', 'side', false)],
          workspaceChats: Object.fromEntries(WORKSPACES.map((id) => [id, 'source']))
        }
      ]
    ]),
    chatFolds: { [botChatFoldKey(hostBotsKey('paired'), 'bot', 'home')]: 'open' },
    chatSteps: {},
    t
  })
  return drawnHostBotSections(result, false, false)[0].data.map(
    ({ row: drawnRow, view }) => view.botChat?.chat.chatId ?? drawnRow.displayName
  )
}

describe('drawHostBotEntries', () => {
  it('lists the reader’s own live worker and an attached row from a chat with no tab under Home Chat, no other worker', () => {
    expect(drawn()).toEqual(['Bot', 'home', 'mine-live', 'attached-idle'])
  })

  it('lists top-level stamped rows and their children under their agent, hides them from Projects when hideBotCreated is on, and shows them in both when off', () => {
    const home = row('folder:home', {
      displayName: 'Alpha',
      workspaceKind: 'folder-workspace',
      botHome: true
    })
    const topLocal = row('repo::/work/top-local', {
      status: 'working',
      botOwner: {
        installationId: 'inst-alpha',
        botId: 'agent-alpha',
        how: 'created',
        placement: 'top-level'
      }
    })
    const topLocalChild = row('repo::/work/top-local-child', {
      parentWorktreeId: topLocal.worktreeId
    })
    const topPaired = row('repo-srv::/srv/top-paired', {
      repoId: 'repo-srv',
      hostId: 'runtime:env-srv',
      botOwner: {
        installationId: 'inst-alpha',
        botId: 'agent-alpha',
        how: 'created',
        placement: 'top-level'
      }
    })
    const stampedNoLineage = row('repo::/work/stamped-no-lineage', {
      botOwner: {
        installationId: 'inst-alpha',
        botId: 'agent-alpha',
        how: 'created'
      }
    })
    const lineageChild = row('repo::/work/lineage-child')
    const lineageForeign = row('repo::/work/lineage-foreign', {
      botOwner: {
        installationId: 'inst-alpha',
        botId: 'agent-other',
        how: 'created'
      }
    })
    const lineageReleased = row('repo::/work/lineage-released', {
      botOwner: {
        installationId: 'inst-alpha',
        botId: 'agent-alpha',
        how: 'created',
        released: true
      }
    })
    const normal = row('repo::/work/normal')
    const allRows = [
      home,
      topLocal,
      topLocalChild,
      topPaired,
      stampedNoLineage,
      lineageChild,
      lineageForeign,
      lineageReleased,
      normal
    ]
    const workspaceLineage: Record<string, WorkspaceLineage> = Object.fromEntries(
      [lineageChild, lineageForeign, lineageReleased].map((r) => [
        `worktree:${r.worktreeId}`,
        {
          childWorkspaceKey: `worktree:${r.worktreeId}`,
          parentWorkspaceKey: 'folder:home',
          origin: 'cli',
          capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
          createdAt: 1
        }
      ])
    )
    const build = (hideBotCreated: boolean) =>
      buildHostBotSections({
        rows: allRows,
        listings: [
          {
            kind: 'listed',
            hostId: LOCAL_EXECUTION_HOST_ID,
            hostLabel: 'Desk',
            bots: [
              {
                id: 'agent-alpha',
                name: 'Alpha',
                folderWorkspaceId: 'home',
                avatar: null,
                paused: false,
                chatSessionId: null
              }
            ],
            hideBotCreated,
            view: DEFAULT_BOT_SIDEBAR_VIEW,
            workspaceLineage,
            worktreeLineage: {}
          }
        ],
        collapsedGroups: new Set(),
        repoHostIdByRepoId: new Map(),
        search: '',
        drawRow: (r) => ({ row: r, view: {} }),
        pairedHostId: 'paired',
        chatTrees: new Map(),
        chatFolds: {},
        chatSteps: {},
        lineageStores: {
          ownInstallationId: 'inst-alpha',
          servers: [{ hostId: 'runtime:env-srv', installationId: 'inst-srv' }]
        },
        t
      })

    const expectedAgentSection = [
      { id: home.worktreeId, depth: 0 },
      { id: topPaired.worktreeId, depth: 1 },
      { id: lineageChild.worktreeId, depth: 1 },
      { id: stampedNoLineage.worktreeId, depth: 1 },
      { id: topLocal.worktreeId, depth: 1 },
      { id: topLocalChild.worktreeId, depth: 2 }
    ]

    const on = build(true)
    // Setting on: agent-owned rows (including top-level and its child) appear once under Alpha and leave Projects.
    expect(
      allRows
        .filter((r) => isProjectListRow(r, on.listedIdentities, new Map()))
        .map((r) => r.worktreeId)
    ).toEqual([lineageForeign.worktreeId, lineageReleased.worktreeId, normal.worktreeId])
    expect(
      on.sections[0].data.map((item) => ({
        id: item.row.worktreeId,
        depth: item.view.projectGroupDepth
      }))
    ).toEqual(expectedAgentSection)
    // Top-level working workspace counts in the row's live worker counts just like nested workers.
    expect(on.sections[0].data[0].view.botFacts?.line.workers).toEqual({
      working: 1,
      permission: 0
    })

    const off = build(false)
    // Setting off: top-level rows and their children appear in both Projects and under Alpha; normal stays unaffected.
    expect(
      allRows
        .filter((r) => isProjectListRow(r, off.listedIdentities, new Map()))
        .map((r) => r.worktreeId)
    ).toEqual([
      topLocal.worktreeId,
      topLocalChild.worktreeId,
      topPaired.worktreeId,
      stampedNoLineage.worktreeId,
      lineageChild.worktreeId,
      lineageForeign.worktreeId,
      lineageReleased.worktreeId,
      normal.worktreeId
    ])
    expect(
      off.sections[0].data.map((item) => ({
        id: item.row.worktreeId,
        depth: item.view.projectGroupDepth
      }))
    ).toEqual(expectedAgentSection)
  })

  it('shows a Show all bots recovery line when Pinned only hides every bot and counts only pin-visible paused search matches', () => {
    const pinnedHome = row('folder:pinned', {
      displayName: 'Alpha',
      workspaceKind: 'folder-workspace',
      botHome: true
    })
    const unpinnedHome = row('folder:unpinned', {
      displayName: 'Beta',
      workspaceKind: 'folder-workspace',
      botHome: true
    })
    const makeListing = (
      pinnedKeys: string[],
      view: Partial<typeof DEFAULT_BOT_SIDEBAR_VIEW>
    ): HostBotListing => ({
      kind: 'listed',
      hostId: LOCAL_EXECUTION_HOST_ID,
      hostLabel: 'Mac',
      bots: [
        {
          id: 'alpha',
          name: 'Alpha',
          folderWorkspaceId: 'pinned',
          avatar: null,
          paused: true,
          chatSessionId: null
        },
        {
          id: 'beta',
          name: 'Beta',
          folderWorkspaceId: 'unpinned',
          avatar: null,
          paused: true,
          chatSessionId: null
        }
      ],
      hideBotCreated: true,
      view: { ...DEFAULT_BOT_SIDEBAR_VIEW, ...view },
      pinnedKeys,
      workspaceLineage: {},
      worktreeLineage: {}
    })
    const run = (
      listing: HostBotListing,
      opts: { search?: string; ignorePinnedOnly?: boolean } = {}
    ) =>
      buildHostBotSections({
        rows: [pinnedHome, unpinnedHome],
        listings: [listing],
        collapsedGroups: new Set(),
        repoHostIdByRepoId: new Map(),
        search: opts.search ?? '',
        ignorePinnedOnly: opts.ignorePinnedOnly,
        drawRow: (r) => ({ row: r, view: {} }),
        pairedHostId: 'paired',
        chatTrees: new Map(),
        chatFolds: {},
        chatSteps: {},
        t
      })

    // Pinned only with 0 pins shows an explicit empty state with Show all bots recovery.
    const emptyPinned = run(makeListing([], { pinnedOnly: true }))
    expect(emptyPinned.sections[0]?.data).toEqual([])
    expect(emptyPinned.sections[0]?.endLines).toEqual([
      {
        key: 'pinned-only-empty',
        text: 'No pinned bots.',
        action: { kind: 'show-all-bots', label: 'Show all bots' }
      }
    ])

    // Lifting Pinned only locally on the phone restores all bots without desktop changes.
    const recovered = run(makeListing([], { pinnedOnly: true }), { ignorePinnedOnly: true })
    expect(recovered.sections[0]?.count).toBe(2)
    expect(recovered.sections[0]?.endLines).toBeUndefined()

    // With Pinned only + Hide paused, searching an unpinned paused bot does not offer Show paused.
    const pinnedOnlyAndHidePaused = makeListing([`${LOCAL_EXECUTION_HOST_ID}/alpha`], {
      pinnedOnly: true,
      hidePausedBots: true
    })
    const unpinnedSearch = run(pinnedOnlyAndHidePaused, { search: 'Beta' })
    expect(unpinnedSearch.pausedMatches).toBe(0)
    expect(unpinnedSearch.pinnedOnlyHiddenMatches).toBe(1)

    // Searching a pinned paused bot counts it as a paused match that Show paused can reveal.
    const pinnedSearch = run(pinnedOnlyAndHidePaused, { search: 'Alpha' })
    expect(pinnedSearch.pausedMatches).toBe(1)

    // With Pinned only + Hide paused and only paused bots (including a pinned one), keep generic
    // filter-empty feedback without offering a no-op Show all bots, and keep it after ignorePinnedOnly.
    const pinnedPausedEmpty = run(pinnedOnlyAndHidePaused)
    expect(pinnedPausedEmpty.sections[0]?.data).toEqual([])
    expect(pinnedPausedEmpty.sections[0]?.endLines).toEqual([
      {
        key: 'filtered-empty',
        text: 'No bots match these filters.'
      }
    ])
    const pinnedPausedAfterOverride = run(pinnedOnlyAndHidePaused, { ignorePinnedOnly: true })
    expect(pinnedPausedAfterOverride.sections[0]?.data).toEqual([])
    expect(pinnedPausedAfterOverride.sections[0]?.endLines).toEqual([
      {
        key: 'filtered-empty',
        text: 'No bots match these filters.'
      }
    ])

    // With 0 pins + Hide paused and all bots paused, keep No pinned bots recovery first, then keep
    // generic filter-empty feedback after Show all bots instead of leaving a blank section.
    const noPinsAllPaused = makeListing([], { pinnedOnly: true, hidePausedBots: true })
    expect(run(noPinsAllPaused).sections[0]?.endLines).toEqual([
      {
        key: 'pinned-only-empty',
        text: 'No pinned bots.',
        action: { kind: 'show-all-bots', label: 'Show all bots' }
      }
    ])
    expect(run(noPinsAllPaused, { ignorePinnedOnly: true }).sections[0]?.endLines).toEqual([
      {
        key: 'filtered-empty',
        text: 'No bots match these filters.'
      }
    ])

    // When an unpinned active bot passes other filters, Show all bots is offered and reveals it.
    const pinnedPausedWithActiveUnpinned: HostBotListing = {
      ...pinnedOnlyAndHidePaused,
      bots: [pinnedOnlyAndHidePaused.bots[0], { ...pinnedOnlyAndHidePaused.bots[1], paused: false }]
    }
    expect(run(pinnedPausedWithActiveUnpinned).sections[0]?.endLines).toEqual([
      {
        key: 'pinned-only-empty',
        text: 'No bots match these filters.',
        action: { kind: 'show-all-bots', label: 'Show all bots' }
      }
    ])
    const revealedActive = run(pinnedPausedWithActiveUnpinned, { ignorePinnedOnly: true })
    expect(revealedActive.sections[0]?.count).toBe(1)
    expect(revealedActive.sections[0]?.endLines).toBeUndefined()
  })
})
