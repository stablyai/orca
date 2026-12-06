import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botChatFoldKey, type BotChatTreeChat } from '../../../src/shared/bots/bot-chat-tree'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { hostBotChatItems } from './host-bot-chat-items'
import { MobileBotChatRow } from './MobileBotChatRows'
import { setBotChatFold } from './bot-chat-fold-store'
import type * as BotChatFoldStore from './bot-chat-fold-store'
import type { MobileBotChatRowFacts } from './host-bot-row-facts'

vi.mock('react-native', async () => {
  const { createElement } = await import('react')
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(false),
      addEventListener: () => ({ remove: () => {} })
    },
    Animated: {
      Value: class {
        interpolate() {
          return '0deg'
        }
        setValue() {}
      },
      View: 'AnimatedView',
      loop: () => ({ start: () => {}, stop: () => {} }),
      timing: () => ({ start: () => {}, stop: () => {} })
    },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Easing: { linear: (v: number) => v },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
    // Rows draw their press look from a render function, so call it the way Pressable does.
    Pressable: ({ children, ...props }: { children?: unknown }) =>
      createElement(
        'Pressable',
        props,
        typeof children === 'function' ? children({ pressed: false }) : children
      ),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: 'Text',
    View: 'View'
  }
})

// The design-system primitives wrap react-native through react-native-css; route them to the stubs above.
vi.mock('react-native-css/components/ActivityIndicator', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ActivityIndicator: reactNative.ActivityIndicator ?? 'ActivityIndicator' }
})
vi.mock('react-native-css/components/Image', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Image: reactNative.Image ?? 'Image' }
})
vi.mock('react-native-css/components/KeyboardAvoidingView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { KeyboardAvoidingView: reactNative.KeyboardAvoidingView ?? 'KeyboardAvoidingView' }
})
vi.mock('react-native-css/components/Pressable', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Pressable: reactNative.Pressable ?? 'Pressable' }
})
vi.mock('react-native-css/components/ScrollView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ScrollView: reactNative.ScrollView ?? 'ScrollView' }
})
vi.mock('react-native-css/components/Text', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Text: reactNative.Text ?? 'Text' }
})
vi.mock('react-native-css/components/TextInput', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { TextInput: reactNative.TextInput ?? 'TextInput' }
})
vi.mock('react-native-css/components/View', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { View: reactNative.View ?? 'View' }
})
vi.mock('react-native-css', () => ({ styled: (component: unknown) => component }))

vi.mock('../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: () => Promise.resolve(null),
    setItem: () => Promise.resolve()
  }
}))

vi.mock('lucide-react-native', () => ({
  ChevronDown: 'ChevronDown',
  ChevronRight: 'ChevronRight',
  MessageSquare: 'MessageSquare',
  Play: 'Play',
  Sparkles: 'Sparkles',
  Zap: 'Zap'
}))

vi.mock('./MobileBotChatLeading', () => ({
  ChatBadgedIcon: () => null,
  useMobileBotChatLabel: (_chat: unknown, title: string) => title
}))

vi.mock('./bot-chat-fold-store', async (importOriginal) => {
  const actual = await importOriginal<typeof BotChatFoldStore>()
  return {
    ...actual,
    setBotChatFold: vi.fn()
  }
})

const HOME_WORKTREE: Worktree = {
  worktreeId: 'folder:bot-home',
  isActive: false,
  path: '/tmp/bot-home',
  repoId: 'repo-1',
  repo: 'repo',
  branch: 'main',
  displayName: 'Alpha Bot',
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unread: false,
  isPinned: false,
  linkedPR: null
}

function makeHomeChat(runningCount: number, waitingCount = 0): BotChatTreeChat {
  return {
    chatId: 'chat-home',
    title: 'Home Chat',
    origin: 'home',
    live: 'idle',
    lastActiveAt: 1_700_000_000_000,
    unread: false,
    closed: false,
    tab: true,
    running: [
      ...Array.from({ length: waitingCount }, (_, index) => ({
        key: `wait-${index}`,
        title: `Waiting worker ${index + 1}`,
        state: 'needs-you' as const,
        startedAt: 1_700_000_000_000,
        worktreeId: `wt-wait-${index}`
      })),
      ...Array.from({ length: runningCount }, (_, index) => ({
        key: `run-${index}`,
        title: `Running worker ${index + 1}`,
        state: 'running' as const,
        startedAt: 1_700_000_000_000,
        worktreeId: `wt-run-${index}`
      }))
    ],
    runningTotal: runningCount + waitingCount,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
}

function renderRow(
  facts: MobileBotChatRowFacts,
  onOpen: (home: Worktree, paneKey: string) => void
) {
  let renderer: ReactTestRenderer
  act(() => {
    renderer = create(
      createElement(MobileBotChatRow, {
        home: HOME_WORKTREE,
        facts,
        dimmed: false,
        isReadOnly: false,
        onOpen
      })
    )
  })
  return renderer!
}

function pressableAncestor(node: ReactTestInstance): ReactTestInstance | null {
  let current: ReactTestInstance | null = node.parent
  while (current) {
    if (String(current.type) === 'Pressable') {
      return current
    }
    current = current.parent
  }
  return null
}

function findTextNode(renderer: ReactTestRenderer, expected: string): ReactTestInstance {
  const match = renderer.root
    .findAll((node) => String(node.type) === 'Text')
    .find((node) => {
      const text = node.children
        .filter((child): child is string => typeof child === 'string')
        .join('')
      return text === expected
    })
  if (!match) {
    throw new Error(`Could not find Text node "${expected}"`)
  }
  return match
}

describe('MobileBotChatRow', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('unfolds running sessions without opening Home Chat when tapping the "N running" summary', () => {
    const onOpen = vi.fn()
    const facts: MobileBotChatRowFacts = {
      hostKey: 'host-1',
      botId: 'bot-1',
      chat: makeHomeChat(7),
      foldable: true,
      open: false,
      trailing: { kind: 'summary', counts: { waiting: 0, running: 7 } }
    }
    const renderer = renderRow(facts, onOpen)
    const pressables = renderer.root.findAll((node) => String(node.type) === 'Pressable')
    // No nested Pressables: the row splits into sibling open and fold controls.
    for (const pressable of pressables) {
      expect(pressableAncestor(pressable)).toBeNull()
    }

    const summaryText = findTextNode(renderer, '7 running')
    const summaryPressable = pressableAncestor(summaryText)
    expect(summaryPressable).not.toBeNull()
    expect(summaryPressable?.props.accessibilityState).toEqual({ expanded: false })

    act(() => {
      summaryPressable?.props.onPress({ stopPropagation: vi.fn() })
    })

    expect(setBotChatFold).toHaveBeenCalledWith('host-1', 'bot-1', 'chat-home', 'open')
    expect(onOpen).not.toHaveBeenCalled()

    // Tapping the Home Chat title still opens Home Chat without toggling the fold.
    const titlePressable = pressableAncestor(findTextNode(renderer, 'Home Chat'))
    expect(titlePressable).not.toBeNull()
    expect(titlePressable).not.toBe(summaryPressable)

    act(() => {
      titlePressable?.props.onPress({ stopPropagation: vi.fn() })
    })

    expect(onOpen).toHaveBeenCalledWith(HOME_WORKTREE, chatPaneKey('chat-home'))
    expect(setBotChatFold).toHaveBeenCalledTimes(1)
  })

  it('unfolds waiting and running sessions when tapping "1 needs you · 6 running" and folds back when open', () => {
    const onOpen = vi.fn()
    const folded = renderRow(
      {
        hostKey: 'host-1',
        botId: 'bot-1',
        chat: makeHomeChat(6, 1),
        foldable: true,
        open: false,
        trailing: { kind: 'summary', counts: { waiting: 1, running: 6 } }
      },
      onOpen
    )

    const summaryPressable = pressableAncestor(findTextNode(folded, '1 needs you · 6 running'))
    expect(summaryPressable).not.toBeNull()
    expect(String(summaryPressable?.props.accessibilityLabel)).toContain('1 needs you · 6 running')

    act(() => {
      summaryPressable?.props.onPress({ stopPropagation: vi.fn() })
    })

    expect(setBotChatFold).toHaveBeenCalledWith('host-1', 'bot-1', 'chat-home', 'open')
    expect(onOpen).not.toHaveBeenCalled()
    expect(botChatFoldKey('host-1', 'bot-1', 'chat-home')).toBe('host-1\u0000bot-1\u0000chat-home')

    vi.clearAllMocks()

    const unfolded = renderRow(
      {
        hostKey: 'host-1',
        botId: 'bot-1',
        chat: makeHomeChat(6, 1),
        foldable: true,
        open: true,
        trailing: { kind: 'time', at: 1_700_000_000_000 }
      },
      onOpen
    )

    const chevronPressable = pressableAncestor(
      unfolded.root.find((node) => String(node.type) === 'ChevronDown')
    )
    expect(chevronPressable).not.toBeNull()
    expect(chevronPressable?.props.accessibilityState).toEqual({ expanded: true })

    act(() => {
      chevronPressable?.props.onPress({ stopPropagation: vi.fn() })
    })

    expect(setBotChatFold).toHaveBeenCalledWith('host-1', 'bot-1', 'chat-home', 'folded')
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('reveals waiting-on-user workers first once tapping "1 needs you · 1 running" unfolds Home Chat', () => {
    const onOpen = vi.fn()
    const homeChat = makeHomeChat(1, 1)
    const workerRow = (worktreeId: string, displayName: string): Worktree => ({
      ...HOME_WORKTREE,
      worktreeId,
      path: `/tmp/${worktreeId}`,
      branch: worktreeId,
      displayName
    })
    const branches = [
      { id: 'wt-run-0', lines: [{ row: workerRow('wt-run-0', 'Running worker 1'), view: {} }] },
      { id: 'wt-wait-0', lines: [{ row: workerRow('wt-wait-0', 'Waiting worker 1'), view: {} }] }
    ]
    const foldedItems = hostBotChatItems({
      tree: {
        chats: [homeChat],
        workspaceChats: { 'wt-run-0': 'chat-home', 'wt-wait-0': 'chat-home' }
      },
      branches,
      home: { row: HOME_WORKTREE, view: {} },
      homeIdentity: 'local:folder:bot-home',
      hostKey: 'host-1',
      botId: 'bot-1',
      folds: {},
      steps: {},
      dimmed: false
    })
    expect(foldedItems).toHaveLength(1)
    const chatFacts = foldedItems![0].view.botChat!
    expect(chatFacts.open).toBe(false)
    expect(chatFacts.trailing).toEqual({ kind: 'summary', counts: { waiting: 1, running: 1 } })

    const renderer = renderRow(chatFacts, onOpen)
    const summaryPressable = pressableAncestor(findTextNode(renderer, '1 needs you · 1 running'))
    act(() => {
      summaryPressable?.props.onPress({ stopPropagation: vi.fn() })
    })
    expect(setBotChatFold).toHaveBeenCalledWith('host-1', 'bot-1', 'chat-home', 'open')
    expect(onOpen).not.toHaveBeenCalled()

    const unfoldedItems = hostBotChatItems({
      tree: {
        chats: [homeChat],
        workspaceChats: { 'wt-run-0': 'chat-home', 'wt-wait-0': 'chat-home' }
      },
      branches,
      home: { row: HOME_WORKTREE, view: {} },
      homeIdentity: 'local:folder:bot-home',
      hostKey: 'host-1',
      botId: 'bot-1',
      folds: { [botChatFoldKey('host-1', 'bot-1', 'chat-home')]: 'open' },
      steps: {},
      dimmed: false
    })
    expect(
      unfoldedItems?.map((entry) => entry.view.botChat?.chat.chatId ?? entry.row.worktreeId)
    ).toEqual(['chat-home', 'wt-wait-0', 'wt-run-0'])
  })
})
