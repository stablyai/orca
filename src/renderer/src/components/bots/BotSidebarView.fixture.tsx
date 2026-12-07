import { useRef } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSplit, SidebarProjectsListSlot } from '../sidebar/SidebarBotsSplit'
import SidebarHeader from '../sidebar/chrome/SidebarHeader'
import WorktreeList from '../sidebar/worktree-list/listing/WorktreeList'
import {
  repo,
  worktree
} from '../sidebar/worktree-list/grouping/worktree-list-groups-test-fixtures'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { SidebarBotsSection } from './SidebarBotsSection'
import { useAppStore } from '@/store'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'

const bots: Bot[] = ['Release helper', 'Notes helper'].map((name, index) => ({
  id: `helper-${index}`,
  name,
  hostId: 'local',
  folder: `helper-${index}`,
  folderWorkspaceId: `fw-helper-${index}`,
  agent: 'claude',
  avatar: mascotAvatar(index === 0 ? 'D1' : 'K2'),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home',
  sidebarOrder: index,
  createdAt: 1,
  updatedAt: 1
}))

function chat(chatId: string, title: string, origin: 'home' | 'side'): BotChatTreeChat {
  return {
    chatId,
    title,
    origin,
    live: 'idle',
    lastActiveAt: 0,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
}

const worker = { ...worktree, id: 'bot-worker', displayName: 'Release workspace' }
const workerKey = worktreeWorkspaceKey(worker.id)

function Sidebar(): React.JSX.Element {
  const scrollOffsetRef = useRef(0)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor>(null)
  const projectsCollapsed = useAppStore((s) => s.collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY))
  return (
    <ConfirmationDialogProvider>
      <div className="flex h-[480px] flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
        <SidebarBotsSplit projectsCollapsed={projectsCollapsed}>
          <SidebarBotsSection onOpenBot={() => {}} />
        </SidebarBotsSplit>
        <SidebarHeader collapsible onWorkspaceBoardMenuOpenChange={() => {}} />
        <SidebarProjectsListSlot botsShown collapsed={projectsCollapsed}>
          <WorktreeList scrollOffsetRef={scrollOffsetRef} scrollAnchorRef={scrollAnchorRef} />
        </SidebarProjectsListSlot>
      </div>
    </ConfirmationDialogProvider>
  )
}

export const chatsAndWorkspaces = defineFixture({
  width: 320,
  store: {
    sidebarBotsHeight: 240,
    repos: [repo],
    worktreesByRepo: { [repo.id]: [worktree, worker] },
    activeWorktreeId: worktree.id,
    activeWorkspaceKey: worktreeWorkspaceKey(worktree.id),
    activeWorkspaceExecutionHostId: 'local',
    folderWorkspaces: bots.map((bot) =>
      makeFolderWorkspace({
        id: bot.folderWorkspaceId,
        projectGroupId: 'bots',
        name: bot.name,
        folderPath: `/home/me/.orca/bots/${bot.folder}`
      })
    ),
    workspaceLineageByChildKey: {
      [workerKey]: {
        childWorkspaceKey: workerKey,
        parentWorkspaceKey: folderWorkspaceKey('fw-helper-0'),
        origin: 'orchestration' as const,
        capture: { source: 'orchestration-context' as const, confidence: 'explicit' as const },
        createdAt: 1
      }
    }
  },
  setup: () =>
    stubBots(bots, undefined, {
      results: {
        'bots.chatTree': {
          chats: [chat('home', 'Home Chat', 'home'), chat('planning', 'Planning Chat', 'side')],
          workspaceChats: { [worker.id]: 'planning' }
        }
      }
    }),
  render: () => <Sidebar />
})

export const compactHidden = defineFixture({
  ...chatsAndWorkspaces,
  store: {
    ...chatsAndWorkspaces.store,
    botSidebarView: {
      sortBy: 'manual',
      hidePausedBots: false,
      hideSleepingBots: false,
      hideSharedBots: false,
      hideSleepingWorkers: false,
      compactRows: true
    }
  }
})

export const compactShown = defineFixture({
  ...compactHidden,
  store: {
    ...compactHidden.store,
    botSidebarView: { ...compactHidden.store!.botSidebarView!, hideBotChats: false }
  }
})

export const projectsFolded = defineFixture({
  ...compactHidden,
  store: { ...compactHidden.store, collapsedGroups: new Set([PROJECTS_SECTION_GROUP_KEY]) }
})

export const compactMenu = defineFixture({
  ...compactHidden,
  interact: (frame) => {
    frame
      .querySelector<HTMLButtonElement>('[aria-label="Bot options"], [aria-label="Bot 选项"]')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }))
  }
})
