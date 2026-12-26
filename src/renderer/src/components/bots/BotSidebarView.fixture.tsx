import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/sidebar/bot-sidebar-view'
import { useRef } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/chat-tree/bot-chat-tree'
import { botChatFoldKey } from '../../../../shared/bots/chat-tree/bot-chat-tree'
import type { BotGroup } from '../../../../shared/bots/groups/bot-group'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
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
import { SidebarBotsSection } from './sidebar/SidebarBotsSection'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getLineageGroupKey,
  PROJECTS_SECTION_GROUP_KEY
} from '../../../../shared/sidebar-list/sections/group-keys'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'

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
  shares:
    index === 1
      ? [
          {
            kind: 'account',
            shareId: 'share-1',
            accountId: 'alice',
            name: 'Alice',
            email: 'alice@example.com',
            addedAt: 1
          }
        ]
      : [],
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
    lastActiveAt: Date.now(),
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

const workers = ['Release workspace', 'Review workspace', 'Shared workspace'].map(
  (displayName, index) => ({
    ...worktree,
    id: `bot-worker-${index}`,
    displayName
  })
)
const group: BotGroup = {
  id: 'crew',
  name: 'Release crew',
  hostId: 'local',
  revision: 1,
  folder: 'crew',
  folderWorkspaceId: 'fw-crew',
  createdAt: 3,
  members: bots.map((bot) => ({ botId: bot.id, sessionId: `chat-${bot.id}` })),
  replyMode: { kind: 'all' }
}

function Sidebar(): React.JSX.Element {
  const scrollOffsetRef = useRef(0)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor>(null)
  const projectsCollapsed = useAppStoreKey('collapsedGroups', (groups) =>
    groups.has(PROJECTS_SECTION_GROUP_KEY)
  )
  return (
    <ConfirmationDialogProvider>
      <div className="flex h-[480px] flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
        <SidebarBotsSplit projectsCollapsed={projectsCollapsed}>
          <SidebarBotsSection onOpenBot={() => {}} />
        </SidebarBotsSplit>
        <SidebarHeader collapsible onWorkspaceBoardMenuOpenChange={() => {}} />
        <SidebarProjectsListSlot botsShown collapsed={projectsCollapsed}>
          <WorktreeList
            visible
            scrollOffsetRef={scrollOffsetRef}
            scrollAnchorRef={scrollAnchorRef}
          />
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
    worktreesByRepo: { [repo.id]: [worktree, ...workers] },
    botChatFolds: {
      [botChatFoldKey('local', 'helper-0', 'planning')]: 'open',
      [botChatFoldKey('local', 'helper-1', 'planning')]: 'open'
    },
    activeWorktreeId: worktree.id,
    activeWorkspaceKey: worktreeWorkspaceKey(worktree.id),
    activeWorkspaceExecutionHostId: 'local',
    folderWorkspaces: [...bots, group].map((bot) =>
      makeFolderWorkspace({
        id: bot.folderWorkspaceId,
        projectGroupId: 'bots',
        name: bot.name,
        folderPath: `/home/me/.orca/bots/${bot.folder}`
      })
    ),
    workspaceLineageByChildKey: Object.fromEntries(
      workers.map((worker, index) => {
        const workerKey = worktreeWorkspaceKey(worker.id)
        return [
          workerKey,
          {
            childWorkspaceKey: workerKey,
            parentWorkspaceKey: folderWorkspaceKey(index === 2 ? 'fw-helper-1' : 'fw-helper-0'),
            origin: 'orchestration' as const,
            capture: { source: 'orchestration-context' as const, confidence: 'explicit' as const },
            createdAt: 1
          }
        ]
      })
    )
  },
  setup: () => {
    stubBots(bots, undefined, {
      results: {
        'bots.groups.list': { groups: [group] },
        'bots.chatTree': {
          chats: [chat('home', 'Home Chat', 'home'), chat('planning', 'Planning Chat', 'side')],
          workspaceChats: Object.fromEntries(workers.map((worker) => [worker.id, 'planning']))
        }
      }
    })
    publishBotGroups([group])
  },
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
      hidePoppedOutBots: false,
      workerDisplay: DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay,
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

const pause = (ms = 350) => new Promise((resolve) => setTimeout(resolve, ms))
function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

export const switchAndReveal = defineFixture({
  ...compactHidden,
  store: {
    ...compactHidden.store,
    collapsedGroups: new Set([getLineageGroupKey(folderWorkspaceKey('fw-helper-1'))])
  },
  interact: async (frame) => {
    await pause(1200)
    const folded = getLineageGroupKey(folderWorkspaceKey('fw-helper-1'))
    const options = frame.querySelector<HTMLButtonElement>(
      '[aria-label="Bot options"], [aria-label="Bot 选项"]'
    )
    ensure(options, 'Bot options missing')
    const open = async () => {
      options.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false })
      )
      await pause()
    }
    const find = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find((item) =>
        item.textContent?.includes(label)
      )
    const noChildren = () =>
      !frame.textContent?.includes('Planning Chat') &&
      !frame.textContent?.includes('Release workspace') &&
      !frame.textContent?.includes('Shared workspace')
    ensure(
      noChildren() && !frame.querySelector('[data-bots-collapse-toggle]'),
      'hidden mode exposed children or bulk fold'
    )
    ensure(
      frame.textContent?.includes('Release crew') && frame.textContent?.includes('Notes helper'),
      'group or shared bot missing'
    )
    useAppStore.setState({
      activeWorktreeId: workers[2]!.id,
      activeWorkspaceKey: worktreeWorkspaceKey(workers[2]!.id)
    })
    requestScrollToCurrentWorkspaceReveal()
    await pause(800)
    ensure(
      noChildren() && useAppStore.getState().collapsedGroups.has(folded),
      'reveal exposed or unfolded a bot'
    )
    await open()
    const hide = find('隐藏内部会话') ?? find('Hide bot chats')
    ensure(hide?.getAttribute('aria-checked') === 'true', 'hide switch not on')
    hide.click()
    await pause(1000)
    ensure(
      frame.textContent?.includes('Planning Chat') &&
        frame.textContent?.includes('Release workspace'),
      'tree did not restore'
    )
    ensure(useAppStore.getState().collapsedGroups.has(folded), 'saved fold changed')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await pause()
    const bulk = frame.querySelector<HTMLButtonElement>('[data-bots-collapse-toggle] button')
    ensure(bulk, 'bulk fold missing in restored mode')
    bulk.click()
    await pause()
    bulk.click()
    await pause()
    ensure(
      !useAppStore.getState().collapsedGroups.has(folded),
      'bulk expand did not unfold shared bot'
    )
    await open()
    const hideAgain = find('隐藏内部会话') ?? find('Hide bot chats')
    ensure(hideAgain, 'hide switch missing')
    hideAgain.click()
    await pause(600)
    ensure(
      noChildren() && !frame.querySelector('[data-bots-collapse-toggle]'),
      'switch back exposed children'
    )
    const compact = find('精简视图') ?? find('Compact view')
    ensure(compact, 'compact switch missing')
    compact.click()
    await pause(800)
    ensure(frame.textContent?.includes('Planning Chat'), 'normal mode did not restore the tree')
    compact.click()
    await pause(600)
    ensure(noChildren(), 'returning to compact mode exposed children')
  }
})

const manyBots = Array.from({ length: 40 }, (_, index) =>
  makeTestBot({
    id: `scroll-${index}`,
    name: `Scroll bot ${index}`,
    hostId: 'local',
    folderWorkspaceId: `scroll-home-${index}`,
    folder: `scroll-${index}`,
    paused: index === 39,
    sidebarOrder: index
  })
)
const manyWorkers = manyBots.map((_, index) => ({
  ...worktree,
  id: `scroll-worker-${index}`,
  displayName: `Scroll workspace ${index}`
}))

export const scrollHidden = defineFixture({
  ...compactHidden,
  store: {
    ...compactHidden.store,
    folderWorkspaces: manyBots.map((bot) =>
      makeFolderWorkspace({
        id: bot.folderWorkspaceId,
        name: bot.name,
        folderPath: `/proof/${bot.id}`,
        projectGroupId: 'bots'
      })
    ),
    worktreesByRepo: { [repo.id]: manyWorkers },
    workspaceLineageByChildKey: Object.fromEntries(
      manyWorkers.map((worker, index) => {
        const key = worktreeWorkspaceKey(worker.id)
        return [
          key,
          {
            childWorkspaceKey: key,
            parentWorkspaceKey: folderWorkspaceKey(`scroll-home-${index}`),
            origin: 'orchestration' as const,
            capture: { source: 'orchestration-context' as const, confidence: 'explicit' as const },
            createdAt: 1
          }
        ]
      })
    )
  },
  setup: () => {
    stubBots(manyBots)
    publishBotGroups([])
  },
  interact: async (frame) => {
    await pause(1200)
    const scroll = frame.querySelector<HTMLElement>('[data-bot-sidebar-list]')
    ensure(scroll && scroll.scrollHeight > scroll.clientHeight, 'bot list did not overflow')
    scroll.scrollTop = scroll.scrollHeight
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
    await pause(600)
    ensure(frame.textContent?.includes('Scroll bot 39'), 'last bot did not render after scroll')
    ensure(
      !frame.textContent?.includes('Scroll workspace') &&
        !frame.querySelector('[data-bots-collapse-toggle]'),
      'scroll exposed internal rows'
    )
    useAppStore.setState((state) => ({
      botSidebarView: { ...state.botSidebarView, hidePausedBots: true }
    }))
    await pause(500)
    ensure(!frame.textContent?.includes('Scroll bot 39'), 'paused bot was not filtered')
    useAppStore.setState((state) => ({
      botSidebarView: { ...state.botSidebarView, hidePausedBots: false }
    }))
    await pause(500)
    scroll.scrollTop = scroll.scrollHeight
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }))
    await pause(500)
    ensure(
      frame.textContent?.includes('Scroll bot 39') &&
        !frame.textContent?.includes('Scroll workspace'),
      'clearing filter exposed internal rows'
    )
  }
})
