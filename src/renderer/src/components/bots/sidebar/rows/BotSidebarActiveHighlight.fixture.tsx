import type React from 'react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { stubBots } from '@/component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { Bot } from '#shared/bot-types'
import { mascotAvatar, type BotMascotId } from '#shared/bot-avatar'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import {
  botChatFoldKey,
  type BotChatTreeChat,
  type BotChatTreeRead
} from '#shared/bots/chat-tree/bot-chat-tree'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { getLineageGroupKey } from '#shared/sidebar-list/sections/group-keys'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from '@/components/bots/sidebar/SidebarBotsSection'
import { pruneBotSidebarPaging } from '@/components/bots/sidebar/bot-sidebar-paging'
import { pruneBotSidebarOlderChats } from '@/components/bots/sidebar/use-bot-sidebar-older-chats'
import { SidebarBotsSplit, SidebarProjectsListSlot } from '@/components/sidebar/SidebarBotsSplit'
import { SidebarContentViewport } from '@/components/sidebar/SidebarContentViewport'
import SidebarHeader from '@/components/sidebar/chrome/SidebarHeader'

const NOW = Date.now()
const MIN = 60_000
const HOUR = 3_600_000

function makeBot(id: string, name: string, mascot: BotMascotId, sidebarOrder: number): Bot {
  return makeTestBot({
    id,
    name,
    folderWorkspaceId: `fw-${id}`,
    avatar: mascotAvatar(mascot),
    chatSessionId: `chat-${id}`,
    sidebarOrder
  })
}

const BOTS: Bot[] = [
  makeBot('disk', 'Disk Space', 'D1', 0),
  makeBot('webmaster', 'Web Ops Bot', 'F1', 1),
  makeBot('release', 'Release manager', 'H1', 2),
  makeBot('security', 'Security auditor', 'K2', 3),
  makeBot('docs', 'Docs writer', 'B1', 4),
  makeBot('triage', 'Ops triage', 'M1', 5),
  makeBot('remote', 'Fleet QA runner', 'N1', 6)
]

const wt = (
  repoId: string,
  name: string,
  extra: Partial<Parameters<typeof makeWorktree>[0]> = {}
) =>
  makeWorktree({
    id: `${repoId}::/${name}`,
    instanceId: `wt-${name}`,
    repoId,
    path: `/${name}`,
    displayName: name,
    ...extra
  })

const WEBMASTER_ACTIVE_WT = wt('repo-web', 'landing-hero-refresh', { isPinned: true })
const WEBMASTER_SECOND_WT = wt('repo-web', 'pricing-copy-audit')
const RELEASE_WT = wt('repo-orca', 'release-v1-4-232')
const REMOTE_WT = wt('repo-qa', 'arm64-smoke-check', { hostId: 'runtime:env-alpha' })

function makeHomeChat(
  chatId: string,
  lastActiveAt: number,
  running: BotChatTreeChat['running'],
  finished: BotChatTreeChat['finished'] = []
): BotChatTreeChat {
  return {
    chatId,
    title: 'Home Chat',
    origin: 'home',
    live: 'idle',
    lastActiveAt,
    unread: false,
    closed: false,
    tab: true,
    running,
    runningTotal: running.length,
    finished,
    finishedTotal: finished.length,
    failedTotal: 0
  }
}

const TREES_BY_BOT: Record<string, BotChatTreeRead> = {
  webmaster: {
    chats: [
      makeHomeChat(
        'chat-webmaster',
        NOW - 14 * MIN,
        [
          {
            key: 'landing-hero-refresh',
            title: 'landing-hero-refresh',
            state: 'running',
            startedAt: NOW - 20 * MIN,
            worktreeId: WEBMASTER_ACTIVE_WT.id
          }
        ],
        [
          {
            key: 'pricing-copy-audit',
            title: 'pricing-copy-audit',
            state: 'done',
            startedAt: NOW - HOUR,
            worktreeId: WEBMASTER_SECOND_WT.id
          }
        ]
      )
    ],
    workspaceChats: {
      [WEBMASTER_ACTIVE_WT.id]: 'chat-webmaster',
      [WEBMASTER_SECOND_WT.id]: 'chat-webmaster'
    }
  },
  release: {
    chats: [
      makeHomeChat('chat-release', NOW - 42 * MIN, [
        {
          key: 'release-v1-4-232',
          title: 'release-v1-4-232',
          state: 'running',
          startedAt: NOW - 45 * MIN,
          worktreeId: RELEASE_WT.id
        }
      ])
    ],
    workspaceChats: { [RELEASE_WT.id]: 'chat-release' }
  }
}

function makeStatus(
  sessionId: string,
  worktreeId: string,
  state: AgentStatusEntry['state'],
  updatedAt: number,
  lastAssistantMessage?: string
): AgentStatusEntry {
  return {
    paneKey: chatPaneKey(sessionId),
    worktreeId,
    agentType: 'claude',
    prompt: '',
    state,
    updatedAt,
    stateStartedAt: updatedAt,
    stateHistory: [],
    ...(lastAssistantMessage ? { lastAssistantMessage } : {})
  }
}

const AGENT_STATUSES: AgentStatusEntry[] = [
  makeStatus(
    'chat-disk',
    folderWorkspaceKey('fw-disk'),
    'done',
    NOW - 3 * HOUR,
    '212 GB free, all clear'
  ),
  makeStatus('worker-hero', WEBMASTER_ACTIVE_WT.id, 'working', NOW - 15_000),
  makeStatus(
    'chat-security',
    folderWorkspaceKey('fw-security'),
    'done',
    NOW - 28 * MIN,
    'Audit clean across 4 repos'
  )
]

function ProjectsStandIn(): React.JSX.Element {
  return (
    <div className="worktree-sidebar-scrollbar h-full overflow-y-auto overflow-x-hidden px-2">
      <div className="pb-1 text-2xs font-medium text-muted-foreground">Pinned</div>
      <div className="mb-2 flex flex-col gap-0.5">
        {['landing-hero-refresh', 'orca-main'].map((name) => (
          <div
            key={name}
            className="rounded-md px-2 py-1 text-xs text-worktree-sidebar-foreground/80"
          >
            {name}
          </div>
        ))}
      </div>
      <div className="pb-1 text-2xs font-semibold text-worktree-sidebar-foreground/80">
        sample-web
      </div>
      <div className="flex flex-col gap-0.5">
        {['main', 'nav-spacing', 'seo-audit'].map((name) => (
          <div
            key={name}
            className="rounded-md px-2 py-1 text-xs text-worktree-sidebar-foreground/80"
          >
            {name}
          </div>
        ))}
      </div>
    </div>
  )
}

const CUSTOM_THEME_CSS =
  '[data-bot-highlight-custom-theme]{--background:#F4F7FC;--foreground:#14223B;--muted-foreground:#52627E;--border:#CFD9EA;--ring:#2F66D0;--sidebar:#EDF2FA;--sidebar-foreground:#14223B;--sidebar-accent:#DFEAFA;--sidebar-accent-foreground:#14223B;--sidebar-border:#CFD9EA;--sidebar-ring:#2F66D0;--worktree-sidebar:#EDF2FA;--worktree-sidebar-foreground:#14223B;--worktree-sidebar-accent:#DFEAFA;--worktree-sidebar-accent-foreground:#14223B;--worktree-sidebar-border:#CFD9EA;--worktree-sidebar-ring:#2F66D0;--worktree-sidebar-active:#D4E2FA;--worktree-sidebar-active-border:#2F66D0;}' +
  '.dark [data-bot-highlight-custom-theme]{--background:#162033;--foreground:#E5EDF8;--muted-foreground:#9FB0CA;--border:#2A3B5C;--ring:#4781EE;--sidebar:#162033;--sidebar-foreground:#E5EDF8;--sidebar-accent:#1E2C47;--sidebar-accent-foreground:#E5EDF8;--sidebar-border:#2A3B5C;--sidebar-ring:#4781EE;--worktree-sidebar:#162033;--worktree-sidebar-foreground:#E5EDF8;--worktree-sidebar-accent:#1E2C47;--worktree-sidebar-accent-foreground:#E5EDF8;--worktree-sidebar-border:#2A3B5C;--worktree-sidebar-ring:#4781EE;--worktree-sidebar-active:#24385B;--worktree-sidebar-active-border:#4781EE;}'

function SidebarFrame({ customTheme = false }: { customTheme?: boolean }): React.JSX.Element {
  return (
    <div
      data-bot-highlight-custom-theme={customTheme ? '' : undefined}
      className="flex flex-col bg-worktree-sidebar text-worktree-sidebar-foreground"
      style={{ height: 640 }}
    >
      {customTheme ? <style>{CUSTOM_THEME_CSS}</style> : null}
      <SidebarContentViewport>
        <SidebarBotsSplit>
          <SidebarBotsSection onOpenBot={() => {}} />
        </SidebarBotsSplit>
        <SidebarHeader collapsible onWorkspaceBoardMenuOpenChange={() => {}} />
        <SidebarProjectsListSlot botsShown>
          <ProjectsStandIn />
        </SidebarProjectsListSlot>
      </SidebarContentViewport>
    </div>
  )
}

function makeSidebarFixture(options: {
  activeWorktreeId: string
  activeWorkspaceKey: WorkspaceKey
  activeHostId?: ExecutionHostId
  webmasterFolded?: boolean
  frontHomeChat?: boolean
  customTheme?: boolean
}) {
  const collapsed = new Set<string>()
  if (options.webmasterFolded) {
    collapsed.add(getLineageGroupKey(folderWorkspaceKey('fw-webmaster')))
  }
  const homeKey = folderWorkspaceKey('fw-webmaster')
  const frontChatStore = options.frontHomeChat
    ? {
        activeView: 'terminal' as const,
        activeGroupIdByWorktree: { [homeKey]: 'grp-home' },
        groupsByWorktree: {
          [homeKey]: [
            { id: 'grp-home', worktreeId: homeKey, activeTabId: 'tab-home', tabOrder: ['tab-home'] }
          ]
        },
        unifiedTabsByWorktree: {
          [homeKey]: [
            {
              id: 'tab-home',
              entityId: 'chat-webmaster',
              groupId: 'grp-home',
              worktreeId: homeKey,
              contentType: 'agent-session' as const,
              label: 'Home Chat',
              customLabel: null,
              color: null,
              sortOrder: 0,
              isPinned: true,
              createdAt: 1
            }
          ]
        }
      }
    : {}

  return defineFixture({
    width: 280,
    store: {
      sidebarBotsHeight: 450,
      activeWorktreeId: options.activeWorktreeId,
      activeWorkspaceKey: options.activeWorkspaceKey,
      ...(options.activeHostId ? { activeWorkspaceExecutionHostId: options.activeHostId } : {}),
      ...(options.webmasterFolded ? { hideBotCreatedWorkspaces: false } : {}),
      ...frontChatStore,
      collapsedGroups: collapsed,
      botChatFolds: {
        [botChatFoldKey('local', 'webmaster', 'chat-webmaster')]: 'open',
        [botChatFoldKey('local', 'release', 'chat-release')]: 'open'
      },
      folderWorkspaces: BOTS.map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `/home/me/.orca/bots/${owner.folder}`,
          executionHostId: owner.hostId,
          isUnread: owner.id === 'security'
        })
      ),
      worktreesByRepo: {
        'repo-web': [WEBMASTER_ACTIVE_WT, WEBMASTER_SECOND_WT],
        'repo-orca': [RELEASE_WT],
        'repo-qa': [REMOTE_WT]
      },
      workspaceLineageByChildKey: Object.fromEntries(
        (
          [
            [WEBMASTER_ACTIVE_WT.id, 'fw-webmaster'],
            [WEBMASTER_SECOND_WT.id, 'fw-webmaster'],
            [RELEASE_WT.id, 'fw-release'],
            [REMOTE_WT.id, 'fw-remote']
          ] as const
        ).map(([worktreeId, homeId]) => {
          const childWorkspaceKey = worktreeWorkspaceKey(worktreeId)
          return [
            childWorkspaceKey,
            {
              childWorkspaceKey,
              parentWorkspaceKey: folderWorkspaceKey(homeId),
              origin: 'orchestration' as const,
              capture: {
                source: 'orchestration-context' as const,
                confidence: 'explicit' as const
              },
              createdAt: 1
            }
          ]
        })
      ),
      agentStatusByPaneKey: acceptedAgentStatuses(
        AGENT_STATUSES.map((entry) => [entry.paneKey, entry])
      )
    },
    setup: () => {
      pruneBotSidebarPaging(new Set())
      pruneBotSidebarOlderChats(new Set())
      stubBots(BOTS)
      const runtime = window.api.runtime
      const call = runtime.call.bind(runtime)
      Reflect.set(window.api, 'runtime', {
        ...runtime,
        call: async (request: { method: string; params?: { botId?: string } }) => {
          if (request.method === 'bots.chatTree') {
            const botId = request.params?.botId
            const tree = botId ? TREES_BY_BOT[botId] : undefined
            return { ok: true, result: tree ?? { chats: [], workspaceChats: {} } }
          }
          return call(request)
        }
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <SidebarFrame customTheme={options.customTheme} />
      </ConfirmationDialogProvider>
    )
  })
}

export const manyBotsActiveWorker = makeSidebarFixture({
  activeWorktreeId: WEBMASTER_ACTIVE_WT.id,
  activeWorkspaceKey: worktreeWorkspaceKey(WEBMASTER_ACTIVE_WT.id)
})

export const activeChatRow = makeSidebarFixture({
  activeWorktreeId: folderWorkspaceKey('fw-webmaster'),
  activeWorkspaceKey: folderWorkspaceKey('fw-webmaster'),
  frontHomeChat: true
})

export const collapsedBotActiveWorker = makeSidebarFixture({
  activeWorktreeId: WEBMASTER_ACTIVE_WT.id,
  activeWorkspaceKey: worktreeWorkspaceKey(WEBMASTER_ACTIVE_WT.id),
  webmasterFolded: true
})

export const activeBotHome = makeSidebarFixture({
  activeWorktreeId: folderWorkspaceKey('fw-webmaster'),
  activeWorkspaceKey: folderWorkspaceKey('fw-webmaster')
})

export const customThemeActiveWorker = makeSidebarFixture({
  activeWorktreeId: WEBMASTER_ACTIVE_WT.id,
  activeWorkspaceKey: worktreeWorkspaceKey(WEBMASTER_ACTIVE_WT.id),
  customTheme: true
})
