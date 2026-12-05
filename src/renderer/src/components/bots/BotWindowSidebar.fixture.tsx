import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { WorkspaceWindowHeader } from '@/app-shell/chrome/WorkspaceWindowHeader'
import type { SingleWorkspaceHeaderLayout } from '@/app-shell/chrome/single-workspace-window-chrome'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import {
  botChatFoldKey,
  type BotChatTreeChat,
  type BotChatTreeRead,
  type BotChatTreeWorker
} from '../../../../shared/bots/bot-chat-tree'
import type { SharedBotHostsState } from '../../../../shared/bots/shared-bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { pruneBotSidebarPaging } from './bot-sidebar-paging'
import { BotWindowSidebarView } from './BotWindowSidebar'
import { pruneBotSidebarOlderChats } from './use-bot-sidebar-older-chats'

const NOW = Date.now()
const MIN = 60_000
const HOUR = 3_600_000
const DAY = 24 * HOUR
const REMOTE_HOST: ExecutionHostId = toRuntimeExecutionHostId('build-box')
const SHARED_HOST: ExecutionHostId = toRuntimeExecutionHostId('shared-env')

function makeBot(overrides: Omit<Partial<Bot>, 'hostId'> & { hostId?: ExecutionHostId } = {}): Bot {
  const { hostId = LOCAL_EXECUTION_HOST_ID, ...rest } = overrides
  return stampBotHost(hostId, {
    id: 'layout-owner',
    name: 'Layout owner',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'layout-owner',
    folderWorkspaceId: 'fw-layout-owner',
    agent: 'claude',
    avatar: mascotAvatar('D1'),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-home',
    sidebarOrder: 0,
    createdAt: 1,
    updatedAt: 1,
    ...rest
  })
}

const mkWorker = (
  name: string,
  state: BotChatTreeWorker['state'],
  minutesAgo: number
): BotChatTreeWorker => ({
  key: name,
  title: name,
  state,
  startedAt: NOW - minutesAgo * MIN,
  worktreeId: `repo-orca::/${name}`
})

const mkChat = (
  chatId: string,
  title: string,
  origin: BotChatTreeChat['origin'],
  lastActiveAt: number,
  extra: Partial<BotChatTreeChat> = {}
): BotChatTreeChat => ({
  chatId,
  title,
  origin,
  live: 'idle',
  lastActiveAt,
  unread: false,
  closed: false,
  tab: false,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0,
  ...extra
})

const CHATS: BotChatTreeChat[] = [
  mkChat('chat-home', 'Home Chat', 'home', NOW - 4 * MIN, {
    live: 'replying',
    tab: true,
    running: [
      mkWorker('eprime-settings-border', 'running', 6),
      mkWorker('switchon-actions', 'running', 4),
      mkWorker('mw-move-e2e', 'running', 1)
    ],
    runningTotal: 3,
    finished: [mkWorker('review-56730', 'done', 14)],
    finishedTotal: 1
  }),
  mkChat('chat-slack', 'Tab strip chip on Windows', 'slack', NOW - 2 * HOUR, { tab: true }),
  mkChat('chat-notes', 'Stage 2 review notes', 'side', NOW - DAY),
  mkChat('chat-old-1', 'Release cut checklist', 'side', NOW - 5 * DAY),
  mkChat('chat-old-2', 'Window restore ordering', 'side', NOW - 7 * DAY)
]

const TREE: BotChatTreeRead = {
  chats: CHATS,
  workspaceChats: {
    'repo-orca::/eprime-settings-border': 'chat-home',
    'repo-orca::/switchon-actions': 'chat-home',
    'repo-orca::/mw-move-e2e': 'chat-home',
    'repo-orca::/review-56730': 'chat-home'
  }
}

const mkStatus = (
  paneKey: string,
  name: string,
  agentType: AgentStatusEntry['agentType'],
  state: AgentStatusEntry['state'],
  minutesAgo: number
): readonly [string, AgentStatusEntry] => [
  paneKey,
  {
    paneKey,
    worktreeId: `repo-orca::/${name}`,
    agentType,
    state,
    prompt: '',
    stateStartedAt: NOW - minutesAgo * MIN,
    updatedAt: NOW - 10_000,
    stateHistory: []
  }
]

const LIVE_STATUSES = acceptedAgentStatuses([
  mkStatus('pane-1', 'eprime-settings-border', 'claude', 'working', 6),
  mkStatus('pane-2', 'switchon-actions', 'codex', 'working', 4),
  mkStatus('pane-3', 'mw-move-e2e', 'codex', 'working', 1),
  mkStatus('pane-4', 'review-56730', 'claude', 'done', 14)
])

function seedSharedHosts(state: SharedBotHostsState): void {
  Reflect.set(window.api, 'sharedBotHosts', {
    list: async () => state,
    onChanged: (listener: (next: SharedBotHostsState) => void) => {
      listener(state)
      return () => {}
    }
  })
  installSharedBotHostCatalog()
}

function seedBotRpcs(tree: BotChatTreeRead): void {
  const responses: Record<string, () => unknown> = {
    'status.get': () => createCompatibleRuntimeStatusResponse(),
    'bots.list': () => ({ ok: true, result: { bots: [] } }),
    'bots.chatTree': () => ({ ok: true, result: tree }),
    'bots.activity': () => ({
      ok: true,
      result: {
        activity: { workers: [], inProgress: [], completed: [], automations: [], waits: [] }
      }
    }),
    'pairedServerAsks.list': () => ({ ok: true, result: { cards: [] } })
  }
  const runtime = window.api.runtime
  const localCall = runtime.call.bind(runtime)
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: async (request: Parameters<typeof localCall>[0]) =>
      responses[request.method]?.() ?? localCall(request)
  })
  const envs = window.api.runtimeEnvironments
  if (envs) {
    const envCall = envs.call.bind(envs)
    Reflect.set(window.api, 'runtimeEnvironments', {
      ...envs,
      call: async (request: Parameters<typeof envCall>[0]) =>
        responses[request.method]?.() ?? envCall(request)
    })
  }
}

function botSidebarFixture(options: {
  bot: Bot
  hostState?: 'live' | 'offline' | 'connecting'
  sharedOwnerName?: string
  openActionsMenu?: boolean
}) {
  const { bot, hostState = 'live', sharedOwnerName, openActionsMenu = false } = options
  const home = makeFolderWorkspace({
    id: bot.folderWorkspaceId,
    executionHostId: bot.hostId,
    projectGroupId: 'bots',
    name: bot.name,
    folderPath: `/home/me/.orca/bots/${bot.folder}`
  })
  const claim: BotWindowClaim = {
    kind: 'bot',
    hostId: bot.hostId,
    homeWorkspaceKey: folderWorkspaceKey(home.id),
    botId: bot.id
  }
  const worktrees = Object.keys(TREE.workspaceChats).map((id) => {
    const name = id.slice('repo-orca::/'.length)
    return makeWorktree({
      id,
      instanceId: `${name}-instance`,
      repoId: 'repo-orca',
      hostId: bot.hostId,
      path: `/${name}`,
      displayName: name
    })
  })
  return defineFixture({
    width: 264,
    store: {
      repos: [
        {
          id: 'repo-orca',
          path: '/repo/orca',
          displayName: 'orca',
          badgeColor: '#525252',
          addedAt: 0
        }
      ],
      folderWorkspaces: [home],
      worktreesByRepo: { 'repo-orca': worktrees },
      workspaceLineageByChildKey: Object.fromEntries(
        worktrees.map((worktree) => [
          worktreeWorkspaceKey(worktree.id),
          {
            childWorkspaceKey: worktreeWorkspaceKey(worktree.id),
            parentWorkspaceKey: folderWorkspaceKey(home.id),
            origin: 'orchestration' as const,
            capture: { source: 'orchestration-context' as const, confidence: 'explicit' as const },
            createdAt: 1
          }
        ])
      ),
      activeWorktreeId: folderWorkspaceKey(home.id),
      activeWorkspaceKey: folderWorkspaceKey(home.id),
      activeWorkspaceExecutionHostId: bot.hostId,
      agentStatusByPaneKey:
        !bot.paused && hostState === 'live' ? LIVE_STATUSES : acceptedAgentStatuses([]),
      botChatFolds: {
        [botChatFoldKey(bot.hostId, bot.id, 'chat-home')]: 'open'
      }
    },
    setup: () => {
      pruneBotSidebarPaging(new Set())
      pruneBotSidebarOlderChats(new Set())
      seedSharedHosts(
        sharedOwnerName
          ? {
              sharing: true,
              hosts: [
                {
                  environmentId: 'shared-env',
                  shareId: 'share-1',
                  botId: bot.id,
                  botName: bot.name,
                  ownerName: sharedOwnerName,
                  agentCard: { mascot: 'H1', color: '#f4c4cf', outfit: 'tie' },
                  link: 'live',
                  accepting: false,
                  placedAt: 1,
                  holds: false,
                  held: []
                }
              ],
              requests: []
            }
          : { sharing: false, hosts: [], requests: [] }
      )
      stubBots(bot.hostId === LOCAL_EXECUTION_HOST_ID ? [bot] : [])
      if (bot.hostId !== LOCAL_EXECUTION_HOST_ID) {
        publishBots([bot], undefined, bot.hostId)
        setBotHostListing({
          hosts: [
            { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
            { hostId: bot.hostId, state: hostState }
          ],
          updateNeeded: []
        })
      }
      seedBotRpcs(TREE)
    },
    interact: async (frame: HTMLElement) => {
      await new Promise((resolve) => setTimeout(resolve, 140))
      if (openActionsMenu) {
        const trigger = frame.querySelector<HTMLButtonElement>('[data-bot-window-actions]')
        trigger?.dispatchEvent(
          new PointerEvent('pointerdown', {
            button: 0,
            ctrlKey: false,
            bubbles: true,
            cancelable: true
          })
        )
        trigger?.click()
        await new Promise((resolve) => setTimeout(resolve, 160))
      }
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="flex h-[460px] flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
          <BotWindowSidebarView bot={bot} home={home} claim={claim} onOpenBot={() => {}} />
        </div>
      </ConfirmationDialogProvider>
    )
  })
}

export const active = botSidebarFixture({ bot: makeBot() })
export const actionsMenu = botSidebarFixture({ bot: makeBot(), openActionsMenu: true })
export const paused = botSidebarFixture({ bot: makeBot({ paused: true }) })
export const offline = botSidebarFixture({
  bot: makeBot({ hostId: REMOTE_HOST }),
  hostState: 'offline'
})
export const sharedReadOnly = botSidebarFixture({
  bot: makeBot({
    id: 'release-helper',
    name: 'Release helper',
    hostId: SHARED_HOST,
    folder: 'release-helper',
    folderWorkspaceId: 'fw-release-helper',
    avatar: mascotAvatar('H1')
  }),
  sharedOwnerName: 'Alice Chen',
  openActionsMenu: true
})

const SLIM_LAYOUT: SingleWorkspaceHeaderLayout = {
  isFullScreen: false,
  showRightSidebarControls: true,
  rightSidebarOpen: false
}

export const slimHeader = defineFixture({
  width: 760,
  store: {
    activeWorktreeId: 'repo-orca::/eprime-settings-border',
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    worktreesByRepo: {
      'repo-orca': [
        makeWorktree({
          id: 'repo-orca::/eprime-settings-border',
          repoId: 'repo-orca',
          hostId: LOCAL_EXECUTION_HOST_ID,
          path: '/eprime-settings-border',
          displayName: 'eprime-settings-border'
        })
      ]
    }
  },
  setup: () => {
    const bot = makeBot()
    stubBots([bot])
    const ownership = window.api.ownership
    if (ownership) {
      Reflect.set(window.api, 'ownership', {
        ...ownership,
        windowKey: 'win-bot-2',
        windowKind: 'bot'
      })
    }
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'win-bot-2',
          windowNumber: 2,
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              homeWorkspaceKey: folderWorkspaceKey(bot.folderWorkspaceId),
              botId: bot.id
            }
          ]
        }
      ],
      ownerByWorkspace: {}
    })
  },
  render: () => (
    <div className="flex flex-col border border-border bg-background">
      <WorkspaceWindowHeader layout={SLIM_LAYOUT} />
    </div>
  )
})
