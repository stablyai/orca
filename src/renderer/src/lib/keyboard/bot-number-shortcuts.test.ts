import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { BotSidebarView } from '#shared/bots/sidebar/bot-sidebar-view'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '#shared/worktree/types'
import { resolveBotNumberShortcutTarget, setVisibleBotShortcutTargets } from './bot-number-shortcuts'

const LOCAL = 'local'

const env = vi.hoisted(() => {
  const emptyStamps = () => ({ table: { byKey: new Map(), keysById: new Map() } })
  return {
    bots: [] as Bot[],
    groups: [] as BotGroup[],
    homes: [] as FolderWorkspace[],
    workersByHome: new Map<string, Worktree[]>(),
    hostDown: new Map<string, 'offline' | 'connecting' | 'full'>(),
    hostState: new Map<string, string>(),
    needsYou: new Map<string, number>(),
    pairedAsk: new Map<string, boolean>(),
    homeStatus: new Map<string, string>(),
    workerStatus: new Map<string, string>(),
    pins: { keys: [] as string[], folded: false },
    mainWindow: true,
    tabWindow: false,
    visibility: { projects: true, bots: true, threads: false },
    showingAgents: false,
    activeWorkspaceKey: null as string | null,
    state: {
      botSidebarView: {
        sortBy: 'manual',
        hidePausedBots: false,
        hideSleepingBots: false,
        hideSharedBots: false,
        hidePoppedOutBots: false,
        hideSleepingWorkers: false,
        workerDisplay: {
          projectBadge: false,
          projectName: false,
          agentIcon: true,
          timestamp: true,
          status: true
        }
      } as BotSidebarView,
      botsVisibleHostIds: null as readonly string[] | null,
      collapsedGroups: new Set<string>(),
      folderActivityStamps: emptyStamps(),
      worktreeActivityStamps: emptyStamps(),
      agentStatusByPaneKey: new Map<string, unknown>()
    }
  }
})

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => env.state } }))
vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => env.bots,
  readBotHostIds: () => [...new Set(env.bots.map((bot) => bot.hostId))],
  readBotHostState: (hostId: string) => env.hostState.get(hostId) ?? 'live',
  readBotItemsNeedingOwner: (bot: Bot) => env.needsYou.get(bot.id) ?? 0,
  readBotPairedServerAsk: (bot: Bot) => env.pairedAsk.get(bot.id) ?? false
}))
vi.mock('@/lib/bot-group-catalog-snapshot', () => ({ readBotGroups: () => env.groups }))
vi.mock('@/lib/bot-host-views', () => ({
  readBotHostDown: (hostId: string) => env.hostDown.get(hostId) ?? null
}))
vi.mock('@/lib/bot-catalog', () => ({ openBotHomeTabById: vi.fn(async () => true) }))
vi.mock('@/lib/bot-group-catalog', () => ({ openBotGroup: vi.fn(async () => ({})) }))
vi.mock('@/lib/bots/hosts/bot-host-kept-homes', () => ({ withKeptBotHomes: (homes: unknown) => homes }))
vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}|${bot.id}`
}))
vi.mock('@/lib/bot-catalog-attention', () => ({ askSet: (keys: readonly string[]) => new Set(keys) }))
vi.mock('@/lib/bot-own-work', () => ({
  readBotOthersWorkScope: () => ({ hasWorkspace: () => false })
}))
vi.mock('@/components/bots/hosts/bot-sidebar-entry-keys', () => ({
  getHostKeyedBotSidebarEntries: (
    bots: readonly Bot[],
    groups: readonly BotGroup[],
    homes: readonly FolderWorkspace[]
  ) => {
    const homeFor = (owner: { folderWorkspaceId: string }) =>
      homes.find((home) => home.id === owner.folderWorkspaceId)
    return [
      ...bots.map((bot) => ({
        kind: 'bot' as const,
        id: `${bot.hostId}/${bot.id}`,
        bot,
        home: homeFor(bot)!
      })),
      ...groups.map((group) => ({
        kind: 'group' as const,
        id: `${group.hostId}/${group.id}`,
        group,
        home: homeFor(group)!
      }))
    ]
  },
  poppedOutBotEntryKeys: () => new Set()
}))
vi.mock('@/components/bots/sidebar/ordering/bot-pins', async (importOriginal) => {
  const actual = await importOriginal<
    typeof import('@/components/bots/sidebar/ordering/bot-pins')
  >()
  return { ...actual, hydrateBotPins: () => {}, readBotPins: () => env.pins }
})
vi.mock('@/components/bots/folders/bot-folder-storage', () => ({
  readBotFolderLayout: () => ({ folders: [], loose: [] })
}))
vi.mock('@/components/bots/folders/bot-folder-partial-view', () => ({
  folderLayoutHere: (layout: unknown) => layout,
  withoutFoldersElsewhere: (layout: unknown) => layout
}))
vi.mock('@/components/bots/folders/bot-sidebar-folders', () => ({
  arrangeFolders: () => null
}))
vi.mock('@/components/bots/needs-you/bot-needs-you-published', () => ({
  readPublishedBotNeedsYou: () => 0
}))
vi.mock('@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state', () => ({
  selectSidebarCycleOrigin: () => env.activeWorkspaceKey
}))
vi.mock('@/components/sidebar/workspace-card/activity/use-worktree-activity-status', () => ({
  selectWorktreeActivityStatus: (_state: unknown, id: string) =>
    env.homeStatus.get(id) ?? 'inactive'
}))
vi.mock('@/components/bots/work/use-bot-worker-statuses', () => ({
  selectStampedBotWorktrees: () => [],
  workerStampsFor: (rows: readonly Worktree[], owner: unknown) => ({ rows, owner }),
  selectBotStoreInstallationId: () => undefined,
  readBotWorkerStatus: (_state: unknown, id: string) => env.workerStatus.get(id) ?? 'inactive'
}))
vi.mock('@/store/slices/worktrees/metadata/cross-store-lineage-parents', () => ({
  selectSidebarChildrenByParentIdentity: () => new Map()
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => ({})
}))
vi.mock('@/lib/workspace/ownership/worktree-host-disconnected', () => ({
  createDisconnectedWorkspacesSelector: () => () => new Set(),
  NO_DISCONNECTED_WORKSPACES: new Set()
}))
vi.mock('#shared/bots/workspaces/bot-homes', () => ({
  getBotWorkerWorktrees: (home: FolderWorkspace) => ({
    childWorktrees: env.workersByHome.get(home.id) ?? []
  })
}))
vi.mock('@/store/workspaces/catalog/workspace-record-fields', () => ({
  selectFolderWorkspaces: () => env.homes
}))
vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({
  readSharedBotHosts: () => [],
  isSharedBotHost: () => false
}))
vi.mock('@/lib/workspace/ownership/window-ownership-client', () => ({
  canHidePoppedOut: () => false,
  isMainWindow: () => env.mainWindow,
  isSecondaryAppWindow: () => false,
  isTabWindow: () => env.tabWindow
}))
vi.mock('@/lib/workspace/ownership/window-ownership-index', () => ({
  getWindowOwnershipIndex: () => ({})
}))
vi.mock('@/lib/activity-center-enabled', () => ({
  selectSidebarShowingAgents: () => env.showingAgents
}))
vi.mock('@/lib/bots-enabled', () => ({ selectBotsEnabled: () => true }))
vi.mock('@/lib/sidebar-section-visibility', () => ({
  sidebarSectionVisibility: () => env.visibility
}))

const bot = (id: string, homeId: string, overrides: Partial<Bot> = {}): Bot =>
  ({
    id,
    hostId: LOCAL,
    folderWorkspaceId: homeId,
    name: id,
    paused: false,
    createdAt: 0,
    ...overrides
  }) as Bot

const group = (id: string, homeId: string, overrides: Partial<BotGroup> = {}): BotGroup =>
  ({
    id,
    hostId: LOCAL,
    folderWorkspaceId: homeId,
    name: id,
    createdAt: 0,
    members: [],
    formerSessionIds: [],
    ...overrides
  }) as BotGroup

const home = (id: string, overrides: Partial<FolderWorkspace> = {}): FolderWorkspace =>
  ({
    id,
    executionHostId: LOCAL,
    connectionId: null,
    lastActivityAt: 0,
    isUnread: false,
    ...overrides
  }) as FolderWorkspace

const worker = (id: string, overrides: Partial<Worktree> = {}): Worktree =>
  ({ id, hostId: LOCAL, lastActivityAt: 0, ...overrides }) as Worktree

const baseView = env.state.botSidebarView

beforeEach(() => {
  env.bots = []
  env.groups = []
  env.homes = []
  env.workersByHome = new Map()
  env.hostDown = new Map()
  env.hostState = new Map()
  env.needsYou = new Map()
  env.pairedAsk = new Map()
  env.homeStatus = new Map()
  env.workerStatus = new Map()
  env.pins = { keys: [], folded: false }
  env.mainWindow = true
  env.tabWindow = false
  env.visibility = { projects: true, bots: true, threads: false }
  env.showingAgents = false
  env.activeWorkspaceKey = null
  env.state.botSidebarView = { ...baseView, sortBy: 'manual' }
  env.state.collapsedGroups = new Set()
  env.state.agentStatusByPaneKey = new Map()
  setVisibleBotShortcutTargets(null)
})

afterEach(() => {
  setVisibleBotShortcutTargets(null)
})

it('orders equal-signal bots by the newest worker activity', () => {
  env.bots = [bot('a', 'home-a'), bot('b', 'home-b')]
  env.homes = [
    home('home-a', { lastActivityAt: 10 }),
    home('home-b', { lastActivityAt: 20 })
  ]
  env.workersByHome.set('home-a', [worker('w-a', { lastActivityAt: 30 })])
  env.state.botSidebarView = { ...baseView, sortBy: 'smart' }

  expect(resolveBotNumberShortcutTarget(0)).toMatchObject({ kind: 'bot', bot: { id: 'a' } })
  expect(resolveBotNumberShortcutTarget(1)).toMatchObject({ kind: 'bot', bot: { id: 'b' } })
})

it('ranks a group whose room needs permission above a working bot', () => {
  env.groups = [group('g', 'home-g', { members: [{ botId: 'a', sessionId: 'sess-g' }] })]
  env.bots = [bot('b', 'home-b')]
  env.homes = [home('home-g'), home('home-b')]
  env.homeStatus.set('folder:home-b', 'working')
  env.state.agentStatusByPaneKey = new Map([
    [
      chatPaneKey('sess-g'),
      {
        state: 'blocked',
        prompt: '',
        updatedAt: Date.now(),
        stateStartedAt: Date.now()
      }
    ]
  ])
  env.state.botSidebarView = { ...baseView, sortBy: 'smart' }

  expect(resolveBotNumberShortcutTarget(0)).toMatchObject({ kind: 'group', group: { id: 'g' } })
  expect(resolveBotNumberShortcutTarget(1)).toMatchObject({ kind: 'bot', bot: { id: 'b' } })
})

it('ranks folded preview bots when the Bots section is saved collapsed', () => {
  env.bots = [bot('a', 'home-a'), bot('b', 'home-b')]
  env.homes = [home('home-a'), home('home-b')]
  env.homeStatus.set('folder:home-b', 'permission')
  env.state.collapsedGroups = new Set(['bots'])

  expect(resolveBotNumberShortcutTarget(0)).toMatchObject({ kind: 'bot', bot: { id: 'b' } })
  expect(resolveBotNumberShortcutTarget(1)).toMatchObject({ kind: 'bot', bot: { id: 'a' } })
})

it('keeps expanded manual order when the Bots section is not collapsed or stands alone', () => {
  env.bots = [bot('a', 'home-a'), bot('b', 'home-b')]
  env.homes = [home('home-a'), home('home-b')]
  env.homeStatus.set('folder:home-b', 'permission')

  expect(resolveBotNumberShortcutTarget(0)).toMatchObject({ kind: 'bot', bot: { id: 'a' } })

  env.state.collapsedGroups = new Set(['bots'])
  env.visibility = { projects: false, bots: true, threads: false }
  expect(resolveBotNumberShortcutTarget(0)).toMatchObject({ kind: 'bot', bot: { id: 'a' } })
})

it('ranks a paused pinned bot by its original record when the Bots section is saved collapsed', () => {
  env.bots = [
    bot('a', 'home-a', { paused: true }),
    bot('b', 'home-b')
  ]
  env.homes = [home('home-a'), home('home-b')]
  env.needsYou.set('a', 1)
  env.homeStatus.set('folder:home-b', 'permission')
  env.pins = { keys: ['local/a'], folded: false }
  env.state.collapsedGroups = new Set(['bots'])

  expect(resolveBotNumberShortcutTarget(0)).toMatchObject({
    kind: 'bot',
    bot: { id: 'b' }
  })
  expect(resolveBotNumberShortcutTarget(1)).toMatchObject({
    kind: 'bot',
    bot: { id: 'a', paused: true }
  })
})

it('resolves no target in a secondary window until its scoped sidebar publishes', () => {
  env.bots = [bot('a', 'home-a')]
  env.homes = [home('home-a')]
  env.mainWindow = false

  expect(resolveBotNumberShortcutTarget(0)).toBeNull()

  const target = { kind: 'bot' as const, bot: env.bots[0]! }
  setVisibleBotShortcutTargets([target])
  expect(resolveBotNumberShortcutTarget(0)).toBe(target)

  setVisibleBotShortcutTargets(null)
  expect(resolveBotNumberShortcutTarget(0)).toBeNull()
})
