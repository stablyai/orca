// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { botChatFoldKey, type BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import type { Worktree } from '../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotSidebarChats } from './BotSidebarChats'
import { visibleNodeWorkers } from './BotSidebarChatItem'
import { BotsRevealProvider } from './bots-sidebar-reveal-context'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import type { BotChatTree } from './use-bot-chat-tree'
import { resolveBotChatDropKind } from './use-bot-chat-hierarchy-drag'
import { groupSidebarBotChatsByHierarchy } from '#shared/bots/bot-chat-hierarchy'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'

import type * as BotHostsModule from '@/lib/bot-hosts'
import type * as BotSessionOpenModule from './bot-session-open'

const mocks = vi.hoisted(() => ({
  callBotRpc: vi.fn().mockResolvedValue({ ok: true, sessionId: 'new-subchat-1' }),
  openBotSession: vi.fn(),
  startAndOpenBotChat: vi.fn(
    (_bot: unknown, start: () => Promise<string>, onError: (error: unknown) => void): void => {
      void start().catch(onError)
    }
  )
}))

vi.mock('@/lib/bot-hosts', async (importOriginal) => {
  const actual = await importOriginal<typeof BotHostsModule>()
  return {
    ...actual,
    callBotRpc: mocks.callBotRpc
  }
})

vi.mock('./bot-session-open', async (importOriginal) => {
  const actual = await importOriginal<typeof BotSessionOpenModule>()
  return {
    ...actual,
    openBotSession: mocks.openBotSession,
    startAndOpenBotChat: mocks.startAndOpenBotChat
  }
})

const NOW = 1_800_000_000_000
const HOME_KEY = folderWorkspaceKey('fw-planner')

const bot: Bot = {
  id: 'bot-planner',
  name: 'Planner Bot',
  hostId: 'local',
  folder: 'planner',
  folderWorkspaceId: 'fw-planner',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home',
  createdAt: 1,
  updatedAt: 1
}

function makeChat(
  chatId: string,
  title: string,
  extra: Partial<BotChatTreeChat> = {}
): BotChatTreeChat {
  return {
    chatId,
    title,
    origin: 'side',
    live: 'idle',
    lastActiveAt: NOW - 60_000,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...extra
  }
}

const EMPTY_WORKSPACES: Worktree[] = []

function queryEl(root: ParentNode, selector: string): HTMLElement {
  const el = root.querySelector(selector)
  if (!(el instanceof HTMLElement)) {
    throw new Error(`Expected HTMLElement matching ${selector}`)
  }
  return el
}

function queryButton(root: ParentNode, selector: string): HTMLButtonElement {
  const el = root.querySelector(selector)
  if (!(el instanceof HTMLButtonElement)) {
    throw new Error(`Expected HTMLButtonElement matching ${selector}`)
  }
  return el
}

function createMockDataTransfer(): DataTransfer {
  const store = new Map<string, string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal DataTransfer stub for happy-dom HTML5 drag-and-drop events
  return {
    effectAllowed: 'all',
    dropEffect: 'none',
    setData: (type: string, value: string) => {
      store.set(type, value)
    },
    getData: (type: string) => store.get(type) ?? ''
  } as unknown as DataTransfer
}

function renderChats(
  chats: BotChatTreeChat[],
  options: {
    workspaces?: Worktree[]
    workspaceChats?: Record<string, string>
    onFrontRowShown?: (shown: boolean) => void
    reveal?: Parameters<typeof BotsRevealProvider>[0]['value']['request']
  } = {}
) {
  const tree: BotChatTree = {
    chats,
    workspaceChats: options.workspaceChats ?? {},
    loadMore: () => {},
    state: 'ready',
    refreshFailed: false,
    landed: true,
    changes: null,
    retry: () => {}
  }
  const workspaces = options.workspaces ?? EMPTY_WORKSPACES
  return render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <BotsRevealProvider value={{ request: options.reveal ?? null, settle: () => {} }}>
          <BotSidebarChats
            bot={bot}
            tree={tree}
            workspaces={workspaces}
            allWorkspaces={workspaces}
            lineageChildrenByParentIdentity={new Map()}
            activeLine={undefined}
            steps={{}}
            onStep={() => {}}
            showOlder={false}
            onToggleOlder={() => {}}
            onOpen={() => {}}
            onFrontRowShown={options.onFrontRowShown}
          />
        </BotsRevealProvider>
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
}

describe('BotSidebarChats parent-child hierarchy', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    mocks.callBotRpc.mockClear()
    mocks.openBotSession.mockClear()
    mocks.startAndOpenBotChat.mockClear()
    Reflect.set(window, 'api', {
      ui: {
        set: vi.fn().mockResolvedValue(undefined)
      }
    })
    useAppStore.setState({
      activeWorkspaceKey: HOME_KEY,
      activeWorktreeId: HOME_KEY,
      botChatFolds: {},
      unifiedTabsByWorktree: { [HOME_KEY]: [] }
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('renders parent chat as collapsible with gutter toggle, child count, and indented children, persisting fold state', () => {
    const chats: BotChatTreeChat[] = [
      makeChat('home', 'Home Chat', { origin: 'home' }),
      makeChat('release-plan', 'Release Planning'),
      makeChat('task-docs', 'Update API docs', {
        parentChatId: 'release-plan',
        unread: true
      }),
      makeChat('task-fix', 'Fix request routing', {
        parentChatId: 'release-plan',
        live: 'replying'
      }),
      makeChat('flat-chat', 'Standalone chat'),
      makeChat('orphan-chat', 'Orphan chat', { parentChatId: 'deleted-parent' })
    ]

    const { container } = renderChats(chats)

    // Parent shows child count badge of 2 and renders indented children container with vertical guide.
    const countBadge = container.querySelector('[data-bot-chat-child-count="2"]')
    expect(countBadge).not.toBeNull()
    expect(countBadge?.textContent).toContain('2')

    const childrenGroup = container.querySelector('[data-bot-chat-children="release-plan"]')
    expect(childrenGroup).not.toBeNull()
    expect(childrenGroup?.className).toContain('border-l')
    expect(childrenGroup?.querySelector('[data-bot-sidebar-chat="task-docs"]')).not.toBeNull()
    expect(childrenGroup?.querySelector('[data-bot-sidebar-chat="task-fix"]')).not.toBeNull()

    // Flat chat and orphaned chat render at top level without hierarchy toggles.
    expect(container.querySelector('[data-bot-sidebar-chat="flat-chat"]')).not.toBeNull()
    expect(container.querySelector('[data-bot-sidebar-chat="orphan-chat"]')).not.toBeNull()
    expect(container.querySelector('[data-bot-chat-hierarchy-toggle="flat-chat"]')).toBeNull()

    // Parent chevron is positioned in the left gutter (absolute) so it does not push the row icon right.
    const toggle = queryButton(container, '[data-bot-chat-hierarchy-toggle="release-plan"]')
    expect(toggle.className).toContain('absolute')

    // Click chevron to collapse parent -> children hide, unread dot & running rollup appear, fold persists.
    fireEvent.click(toggle)

    const foldKey = botChatFoldKey(bot.hostId, bot.id, 'release-plan')
    expect(useAppStore.getState().botChatFolds[foldKey]).toBe('folded')
    expect(container.querySelector('[data-bot-chat-children="release-plan"]')).toBeNull()
    expect(container.querySelector('[data-bot-chat-child-unread]')).not.toBeNull()
    const parentRow = container.querySelector('[data-bot-sidebar-chat="release-plan"]')
    expect(parentRow?.getAttribute('aria-label')).toContain('1 running')

    // Click chevron again to expand -> fold switches to 'open' and children return.
    fireEvent.click(toggle)
    expect(useAppStore.getState().botChatFolds[foldKey]).toBe('open')
    expect(container.querySelector('[data-bot-chat-children="release-plan"]')).not.toBeNull()
  })

  it('supports dragging a chat onto another chat or Home Chat to nest and auto-expands target parent', () => {
    const foldKey = botChatFoldKey(bot.hostId, bot.id, 'main1')
    const homeFoldKey = botChatFoldKey(bot.hostId, bot.id, 'home')
    useAppStore.setState({ botChatFolds: { [foldKey]: 'folded', [homeFoldKey]: 'folded' } })

    const chats: BotChatTreeChat[] = [
      makeChat('home', 'Home Chat', { origin: 'home' }),
      makeChat('main1', 'main1'),
      makeChat('sub1', 'sub1', { parentChatId: 'main1' }),
      makeChat('main2', 'main2')
    ]
    const { container } = renderChats(chats)

    const homeRow = queryEl(container, '[data-bot-sidebar-chat="home"]')
    const main1Row = queryEl(container, '[data-bot-sidebar-chat="main1"]')
    const main2Row = queryEl(container, '[data-bot-sidebar-chat="main2"]')

    // Active Home Chat is not draggable; normal chats are draggable.
    expect(homeRow.getAttribute('draggable')).toBe('false')
    expect(main1Row.getAttribute('draggable')).toBe('true')
    expect(main2Row.getAttribute('draggable')).toBe('true')

    // Normal click still opens the chat without interference.
    fireEvent.click(main2Row)
    expect(mocks.openBotSession).toHaveBeenCalledWith(bot, 'main2')

    const dt = createMockDataTransfer()
    fireEvent.dragStart(main2Row, { dataTransfer: dt })

    // Top-level chat being dragged does not show the unnest drop bar.
    expect(container.querySelector('[data-bot-chat-top-level-drop-zone]')).toBeNull()

    // Hovering Home Chat highlights it as 'nest', matching context menu & CLI --parent.
    fireEvent.dragOver(homeRow, { dataTransfer: dt })
    expect(homeRow.getAttribute('data-bot-chat-drop-target')).toBe('nest')

    // Hovering another valid target moves the 'nest' highlight cleanly.
    fireEvent.dragOver(main1Row, { dataTransfer: dt })
    expect(main1Row.getAttribute('data-bot-chat-drop-target')).toBe('nest')

    // Dropping calls bots.chats.setParent and auto-expands the target parent.
    fireEvent.drop(main1Row, { dataTransfer: dt })
    expect(mocks.callBotRpc).toHaveBeenCalledWith(bot, 'bots.chats.setParent', {
      botId: bot.id,
      chatId: 'main2',
      parentChatId: 'main1'
    })
    expect(useAppStore.getState().botChatFolds[foldKey]).toBe('open')
    expect(main1Row.getAttribute('data-bot-chat-drop-target')).toBeNull()

    // Dropping a normal chat onto Home Chat nests under Home Chat and auto-expands Home Chat.
    mocks.callBotRpc.mockClear()
    const dtHome = createMockDataTransfer()
    fireEvent.dragStart(main2Row, { dataTransfer: dtHome })
    fireEvent.dragOver(homeRow, { dataTransfer: dtHome })
    expect(homeRow.getAttribute('data-bot-chat-drop-target')).toBe('nest')
    fireEvent.drop(homeRow, { dataTransfer: dtHome })
    expect(mocks.callBotRpc).toHaveBeenCalledWith(bot, 'bots.chats.setParent', {
      botId: bot.id,
      chatId: 'main2',
      parentChatId: 'home'
    })
    expect(useAppStore.getState().botChatFolds[homeFoldKey]).toBe('open')
  })

  it('renders Home Chat as a collapsible parent with gutter toggle, count, indented children, and unnesting via top-level zone only', () => {
    const chats: BotChatTreeChat[] = [
      makeChat('home', 'Home Chat', { origin: 'home' }),
      makeChat('home-child', 'Home Child', { parentChatId: 'home' }),
      makeChat('main1', 'main1'),
      makeChat('sub1', 'sub1', { parentChatId: 'main1' })
    ]
    const { container } = renderChats(chats)

    const homeRow = queryEl(container, '[data-bot-sidebar-chat="home"]')
    const homeToggle = queryButton(container, '[data-bot-chat-hierarchy-toggle="home"]')
    const homeChildren = queryEl(container, '[data-bot-chat-children="home"]')
    const homeChildRow = queryEl(container, '[data-bot-sidebar-chat="home-child"]')
    const sub1Row = queryEl(container, '[data-bot-sidebar-chat="sub1"]')

    // Home Chat displays left-gutter toggle, child count badge, and indented child container.
    expect(homeRow.getAttribute('draggable')).toBe('false')
    expect(homeToggle).not.toBeNull()
    expect(homeToggle.className).toContain('absolute')
    expect(homeRow.querySelector('[data-bot-chat-child-count="1"]')).not.toBeNull()
    expect(homeChildren).not.toBeNull()
    expect(homeChildren.className).toContain('border-l')
    expect(homeChildren.querySelector('[data-bot-sidebar-chat="home-child"]')).not.toBeNull()

    // Dragging home-child over Home Chat (its current parent) is a no-op.
    const dtSameParent = createMockDataTransfer()
    fireEvent.dragStart(homeChildRow, { dataTransfer: dtSameParent })
    fireEvent.dragOver(homeRow, { dataTransfer: dtSameParent })
    expect(homeRow.getAttribute('data-bot-chat-drop-target')).toBeNull()
    fireEvent.drop(homeRow, { dataTransfer: dtSameParent })
    expect(mocks.callBotRpc).not.toHaveBeenCalled()

    // Dropping home-child onto the dedicated top-level drop zone moves it back to top level.
    const dtTop = createMockDataTransfer()
    fireEvent.dragStart(homeChildRow, { dataTransfer: dtTop })
    const topZone = queryEl(container, '[data-bot-chat-top-level-drop-zone]')
    expect(topZone).not.toBeNull()
    fireEvent.dragOver(topZone, { dataTransfer: dtTop })
    expect(topZone.getAttribute('data-bot-chat-drop-target')).toBe('top-level')
    fireEvent.drop(topZone, { dataTransfer: dtTop })
    expect(mocks.callBotRpc).toHaveBeenCalledWith(bot, 'bots.chats.setParent', {
      botId: bot.id,
      chatId: 'home-child',
      parentChatId: null
    })
    expect(container.querySelector('[data-bot-chat-top-level-drop-zone]')).toBeNull()

    // Dropping another chat's subchat onto Home Chat nests it under Home Chat (not top-level).
    mocks.callBotRpc.mockClear()
    const dtReparent = createMockDataTransfer()
    fireEvent.dragStart(sub1Row, { dataTransfer: dtReparent })
    fireEvent.dragOver(homeRow, { dataTransfer: dtReparent })
    expect(homeRow.getAttribute('data-bot-chat-drop-target')).toBe('nest')
    fireEvent.drop(homeRow, { dataTransfer: dtReparent })
    expect(mocks.callBotRpc).toHaveBeenCalledWith(bot, 'bots.chats.setParent', {
      botId: bot.id,
      chatId: 'sub1',
      parentChatId: 'home'
    })
  })

  it('rejects dropping a chat onto itself, its current parent, or any descendant', () => {
    const chats: BotChatTreeChat[] = [
      makeChat('home', 'Home Chat', { origin: 'home' }),
      makeChat('parent', 'Parent'),
      makeChat('child', 'Child', { parentChatId: 'parent' }),
      makeChat('grandchild', 'Grandchild', { parentChatId: 'child' })
    ]
    const { container } = renderChats(chats)

    const parentRow = queryEl(container, '[data-bot-sidebar-chat="parent"]')
    const childRow = queryEl(container, '[data-bot-sidebar-chat="child"]')
    const grandchildRow = queryEl(container, '[data-bot-sidebar-chat="grandchild"]')

    // Drag parent over itself, child, and grandchild -> none highlight or call setParent.
    const dt = createMockDataTransfer()
    fireEvent.dragStart(parentRow, { dataTransfer: dt })

    for (const invalidTarget of [parentRow, childRow, grandchildRow]) {
      fireEvent.dragOver(invalidTarget, { dataTransfer: dt })
      expect(invalidTarget.getAttribute('data-bot-chat-drop-target')).toBeNull()
      fireEvent.drop(invalidTarget, { dataTransfer: dt })
    }
    expect(mocks.callBotRpc).not.toHaveBeenCalled()

    // Drag child over its current parent -> no highlight, no RPC call.
    const dt2 = createMockDataTransfer()
    fireEvent.dragStart(childRow, { dataTransfer: dt2 })
    fireEvent.dragOver(parentRow, { dataTransfer: dt2 })
    expect(parentRow.getAttribute('data-bot-chat-drop-target')).toBeNull()
    fireEvent.drop(parentRow, { dataTransfer: dt2 })
    expect(mocks.callBotRpc).not.toHaveBeenCalled()
  })

  it('resolves drop kind rules accurately across edge cases', () => {
    const home = makeChat('home', 'Home Chat', { origin: 'home' })
    const homeChild = makeChat('home-child', 'Home Child', { parentChatId: 'home' })
    const unmadeOwnerHome = makeChat('no-home', 'Home Chat', { origin: 'home' })
    const unmadeTeammateHome = makeChat('no-home:acct-1', 'Home Chat')
    const parent = makeChat('parent', 'Parent')
    const child = makeChat('child', 'Child', { parentChatId: 'parent' })
    const other = makeChat('other', 'Other')
    const chats = [home, homeChild, unmadeOwnerHome, unmadeTeammateHome, parent, child, other]

    expect(resolveBotChatDropKind(home, other, chats)).toBeNull()
    expect(resolveBotChatDropKind(other, unmadeOwnerHome, chats)).toBeNull()
    expect(resolveBotChatDropKind(other, unmadeTeammateHome, chats)).toBeNull()
    expect(resolveBotChatDropKind(parent, parent, chats)).toBeNull()
    expect(resolveBotChatDropKind(parent, child, chats)).toBeNull()
    expect(resolveBotChatDropKind(parent, other, chats)).toBe('nest')
    expect(resolveBotChatDropKind(parent, home, chats)).toBe('nest')
    expect(resolveBotChatDropKind(parent, null, chats)).toBeNull()
    expect(resolveBotChatDropKind(child, parent, chats)).toBeNull()
    expect(resolveBotChatDropKind(child, other, chats)).toBe('nest')
    expect(resolveBotChatDropKind(child, home, chats)).toBe('nest')
    expect(resolveBotChatDropKind(child, null, chats)).toBe('top-level')
    expect(resolveBotChatDropKind(homeChild, home, chats)).toBeNull()
    expect(resolveBotChatDropKind(homeChild, other, chats)).toBe('nest')
    expect(resolveBotChatDropKind(homeChild, null, chats)).toBe('top-level')
  })

  it('creates a new sub-chat under Home Chat, top-level chat, or sub-chat via hover + button and auto-expands parent', async () => {
    const homeFoldKey = botChatFoldKey(bot.hostId, bot.id, 'home')
    const main1FoldKey = botChatFoldKey(bot.hostId, bot.id, 'main1')
    useAppStore.setState({
      botChatFolds: { [homeFoldKey]: 'folded', [main1FoldKey]: 'folded' }
    })

    const chats: BotChatTreeChat[] = [
      makeChat('home', 'Home Chat', { origin: 'home' }),
      makeChat('main1', 'main1'),
      makeChat('sub1', 'sub1', { parentChatId: 'main1' })
    ]
    const { container } = renderChats(chats)

    const homePlus = queryButton(container, '[data-bot-chat-new-subchat="home"]')
    const main1Plus = queryButton(container, '[data-bot-chat-new-subchat="main1"]')
    const sub1Plus = container.querySelector('[data-bot-chat-new-subchat="sub1"]')

    expect(sub1Plus).toBeNull() // main1 starts folded so sub1 is hidden
    expect(homePlus.getAttribute('draggable')).toBe('false')
    expect(homePlus.getAttribute('aria-label')).toBe('New sub-chat')

    // Click + on folded Home Chat -> expands Home Chat, starts sub-chat under home, does not open parent row.
    fireEvent.click(homePlus)
    expect(mocks.openBotSession).not.toHaveBeenCalled()
    expect(useAppStore.getState().botChatFolds[homeFoldKey]).toBe('open')
    expect(mocks.startAndOpenBotChat).toHaveBeenCalledTimes(1)
    expect(mocks.callBotRpc).toHaveBeenCalledWith(bot, 'bots.session.start', {
      botId: bot.id,
      agent: bot.agent,
      parentChatId: 'home'
    })

    // Click + on folded main1 -> expands main1, starts sub-chat under main1.
    mocks.callBotRpc.mockClear()
    mocks.startAndOpenBotChat.mockClear()
    fireEvent.click(main1Plus)
    expect(mocks.openBotSession).not.toHaveBeenCalled()
    expect(useAppStore.getState().botChatFolds[main1FoldKey]).toBe('open')
    expect(mocks.startAndOpenBotChat).toHaveBeenCalledTimes(1)
    expect(mocks.callBotRpc).toHaveBeenCalledWith(bot, 'bots.session.start', {
      botId: bot.id,
      agent: bot.agent,
      parentChatId: 'main1'
    })

    // Once main1 is expanded, sub1 also offers its own + button for nested sub-chats.
    const visibleSub1Plus = queryButton(container, '[data-bot-chat-new-subchat="sub1"]')
    expect(visibleSub1Plus).not.toBeNull()
    mocks.callBotRpc.mockClear()
    fireEvent.click(visibleSub1Plus)
    expect(mocks.callBotRpc).toHaveBeenCalledWith(bot, 'bots.session.start', {
      botId: bot.id,
      agent: bot.agent,
      parentChatId: 'sub1'
    })
  })

  it('orders visibleNodeWorkers to match rendered sidebar order (children before parent workers)', () => {
    const parentChat = makeChat('parent', 'Parent')
    const childChat = makeChat('child', 'Child', { parentChatId: 'parent' })
    const roots = groupSidebarBotChatsByHierarchy<string>([
      {
        chat: parentChat,
        foldable: true,
        open: true,
        trailing: null,
        lines: ['worker-parent'],
        paging: null,
        steps: 0
      },
      {
        chat: childChat,
        foldable: true,
        open: true,
        trailing: null,
        lines: ['worker-child'],
        paging: null,
        steps: 0
      }
    ])
    const foldById = new Map([
      ['parent', 'open' as const],
      ['child', 'open' as const]
    ])
    expect(visibleNodeWorkers(roots[0]!, foldById)).toEqual(['worker-child', 'worker-parent'])
  })

  it('unfolds a folded parent when revealing a worker whose own child chat worker-fold is already open', () => {
    const parentFoldKey = botChatFoldKey(bot.hostId, bot.id, 'parent')
    const childFoldKey = botChatFoldKey(bot.hostId, bot.id, 'child')
    useAppStore.setState({
      botChatFolds: {
        [parentFoldKey]: 'folded',
        [childFoldKey]: 'open'
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Worktree fixture containing only fields read by bot sidebar tree and reveal matching
    const workerLine = {
      id: 'wt-child-worker',
      repoId: 'repo-1',
      name: 'Child worker',
      branch: 'feat/child',
      path: '/tmp/wt-child-worker',
      isMain: false,
      createdAt: NOW - 10_000,
      lastActivityAt: NOW - 10_000
    } as unknown as Worktree
    const chats: BotChatTreeChat[] = [
      makeChat('home', 'Home Chat', { origin: 'home' }),
      makeChat('parent', 'Parent'),
      makeChat('child', 'Child', { parentChatId: 'parent' })
    ]
    renderChats(chats, {
      workspaces: [workerLine],
      workspaceChats: { [workerLine.id]: 'child' },
      reveal: {
        nonce: 1,
        beginRename: false,
        target: {
          section: 'bots',
          entryKey: botSidebarEntryKey(bot),
          hostDown: false,
          worker: {
            id: workerLine.id,
            hostId: null,
            identity: getWorktreeHostIdentity(workerLine),
            ancestors: []
          }
        }
      }
    })
    expect(useAppStore.getState().botChatFolds[parentFoldKey]).toBe('open')
  })

  it('keeps an old parent root out of Show older when a descendant workspace has an attention hold', () => {
    const oldAt = NOW - 48 * 60 * 60 * 1000
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Worktree fixture for older-chat attention hold test
    const heldLine = {
      id: 'wt-attention-child',
      repoId: 'repo-1',
      name: 'Waiting worker',
      branch: 'feat/waiting',
      path: '/tmp/wt-attention-child',
      isMain: false,
      createdAt: oldAt,
      lastActivityAt: oldAt
    } as unknown as Worktree
    // Put attention on the non-active watched workspace belonging to the old child chat.
    useAppStore.setState({
      tabsByWorktree: {
        [heldLine.id]: [makeTab({ id: 'tab-wt-attention-child', worktreeId: heldLine.id })]
      },
      runtimePaneTitlesByTabId: {},
      ptyIdsByTabId: {}
    })
    useAppStore
      .getState()
      .setAgentStatus(
        'tab-wt-attention-child:1',
        { state: 'working', prompt: 'go', agentType: 'claude' },
        'Claude',
        undefined,
        { tabId: 'tab-wt-attention-child', worktreeId: heldLine.id }
      )
    const chats: BotChatTreeChat[] = [
      makeChat('home', 'Home Chat', { origin: 'home', lastActiveAt: NOW }),
      makeChat('old-parent', 'Old Parent', { lastActiveAt: oldAt }),
      makeChat('old-child', 'Old Child', { parentChatId: 'old-parent', lastActiveAt: oldAt }),
      makeChat('old-standalone-1', 'Old Standalone 1', { lastActiveAt: oldAt }),
      makeChat('old-standalone-2', 'Old Standalone 2', { lastActiveAt: oldAt })
    ]
    const { container } = renderChats(chats, {
      workspaces: [heldLine],
      workspaceChats: { [heldLine.id]: 'old-child' }
    })
    // old-parent must remain visible (not folded into "Show N older") because old-child holds attention.
    expect(container.querySelector('[data-bot-sidebar-chat="old-parent"]')).not.toBeNull()
    expect(container.querySelector('[data-bot-sidebar-chat="old-child"]')).not.toBeNull()
  })

  it('reports frontRowShown=false when the active front child chat is hidden under a folded parent', () => {
    const onFrontRowShown = vi.fn()
    const childTab = makeStructuredChatTab({
      id: 'tab-child',
      entityId: 'child-1',
      worktreeId: HOME_KEY
    })
    useAppStore.setState({
      activeView: 'terminal',
      activeWorkspaceKey: HOME_KEY,
      activeWorktreeId: HOME_KEY,
      activeGroupIdByWorktree: { [HOME_KEY]: 'group-1' },
      groupsByWorktree: {
        [HOME_KEY]: [
          {
            id: 'group-1',
            worktreeId: HOME_KEY,
            activeTabId: childTab.id,
            tabOrder: [childTab.id]
          }
        ]
      },
      unifiedTabsByWorktree: { [HOME_KEY]: [childTab] }
    })
    const chats: BotChatTreeChat[] = [
      makeChat('home', 'Home Chat', { origin: 'home' }),
      makeChat('parent-1', 'Parent 1'),
      makeChat('child-1', 'Child 1', { parentChatId: 'parent-1' })
    ]
    const { container } = renderChats(chats, { onFrontRowShown })
    expect(onFrontRowShown).toHaveBeenLastCalledWith(true)

    const toggle = queryButton(container, '[data-bot-chat-hierarchy-toggle="parent-1"]')
    fireEvent.click(toggle)
    expect(onFrontRowShown).toHaveBeenLastCalledWith(false)
  })
})
