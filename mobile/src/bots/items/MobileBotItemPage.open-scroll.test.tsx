import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../src/shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../src/shared/bots/bot-items'
import type { BotItemActivityScrollView } from './use-bot-item-activity-follow'
import { MobileBotItemPage } from './MobileBotItemPage'

const VIEW_HEIGHT = 300
const CONTENT_HEIGHT = 2000

const shown = vi.hoisted((): { item: unknown; events: unknown[] } => ({ item: null, events: [] }))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Keyboard: { dismiss: () => {} },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
}))
vi.mock('lucide-react-native', () => ({
  ChevronUp: 'ChevronUp',
  House: 'House',
  MessageSquare: 'MessageSquare'
}))
// The page's children draw nothing this test reads: only its scroll view and the card's slot matter.
vi.mock('../../components/list/ListGroup', () => ({
  ListGroup: ({ children }: { children?: ReactNode }) => children ?? null,
  SectionHeader: () => null
}))
vi.mock('../../components/list/ListRow', () => ({ LIST_ROW_PADDING: 16, ListRow: () => null }))
vi.mock('../../components/list/MobileEdgeFade', () => ({ MobileEdgeFade: () => null }))
vi.mock('../../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: () => false
}))
vi.mock('../../session/native-chat/lower-region/MobileNativeChatFloatingControls', () => ({
  MobileNativeChatFloatingControls: () => null
}))
vi.mock('../MobileBotTextButton', () => ({ MobileBotTextButton: () => null }))
vi.mock('../host-bot-row-facts', () => ({ mobileBotAvatarSource: () => null }))
vi.mock('./MobileBotItemActivity', () => ({ MobileBotItemActivity: () => null }))
vi.mock('./MobileItemWaitLines', () => ({
  ItemWaitChatOpener: ({ children }: { children?: ReactNode }) => children ?? null
}))
vi.mock('./MobileBotItemCommentBox', () => ({ MobileBotItemCommentBox: () => null }))
vi.mock('./MobileBotItemLinks', () => ({
  useMobileBotItemLinks: () => ({ around: (page: ReactNode) => page, section: null })
}))
vi.mock('./MobileBotItemSheets', () => ({ botItemChatName: () => 'Home Chat' }))
vi.mock('./MobileBotItemStatusIcon', () => ({ MobileBotItemStatusIcon: () => null }))
vi.mock('./MobileBotItemPageHeader', () => ({ MobileBotItemPageHeader: () => null }))
vi.mock('./MobileBotItemDescription', () => ({ MobileBotItemDescription: () => null }))
vi.mock('../../hooks/use-now', () => ({ useNow: () => 0 }))
vi.mock('./use-phone-bot-item-view', () => ({
  usePhoneBotItemView: () => ({
    item: shown.item,
    events: shown.events,
    hasEarlier: false,
    failed: false,
    notFound: false,
    loadEarlier: () => {},
    retry: () => {}
  })
}))
vi.mock('./use-phone-bot-item-pending-comments', () => ({
  usePhoneBotItemPendingComments: () => ({
    shown: [],
    send: () => {},
    retry: () => {},
    discard: () => {}
  })
}))
vi.mock('./bot-item-comment-drafts', () => ({
  botItemCommentDraftKey: () => 'draft',
  useBotItemCommentDraftEmpty: () => true
}))
vi.mock('../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs', () => ({
  useMobileNativeChatDraftInputs: () => [],
  useMobileComposerFocused: () => false,
  setMobileComposerFocused: () => {}
}))
vi.mock('./use-phone-bot-item-question-steps', () => ({
  useBotItemQuestionSteps: () => ({
    sent: null,
    quick: () => {},
    fromBox: () => {},
    waitingLine: null,
    replyMark: null
  })
}))
vi.mock('../../session/native-chat/composer/menus/MobileNativeChatComposerMenuHost', () => ({
  MobileNativeChatComposerMenuHost: ({ children }: { children?: ReactNode }) => children ?? null
}))
vi.mock('../../session/native-chat/input/prompts/MobileNativeChatAsk', () => ({
  MobileNativeChatAsk: 'MobileNativeChatAsk'
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  shown.item = null
  shown.events = []
})

/** A scroll view that lands where it is told, as a native one does. */
function fakeScrollView() {
  const view = {
    y: 0,
    contentHeight: 0,
    height: VIEW_HEIGHT,
    scrollTo: ({ y }: { y: number }) => {
      view.y = Math.max(0, Math.min(y, view.contentHeight - view.height))
    },
    scrollToEnd: () => {
      view.y = Math.max(0, view.contentHeight - view.height)
    },
    measureInWindow: (callback: (x: number, y: number, w: number, h: number) => void) =>
      callback(0, 0, 400, view.height)
  } satisfies BotItemActivityScrollView & { y: number; contentHeight: number; height: number }
  return view
}

const askEvent: BotItemEvent = {
  id: 'e9',
  kind: 'commented',
  actor: { kind: 'bot', botId: 'bot-a', chatId: 'chat-home' },
  data: {
    text: 'Ready to ship. Which branch?',
    ask: {
      questions: [{ prompt: 'Which branch?', options: [{ label: 'main' }, { label: 'release' }] }]
    }
  },
  at: 9
}

const needsYou: BotItem = makeTestBotItem(1, {
  status: 'needs_you',
  waitingAsk: askEvent.id,
  lastEventId: askEvent.id,
  question: {
    eventId: askEvent.id,
    text: 'Which branch?',
    decisions: [
      {
        question: 'Which branch?',
        replies: [
          { label: 'main', recommended: false },
          { label: 'release', recommended: false }
        ]
      }
    ]
  }
})

const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

/** Opens the item's page, then lays its scroll view out over a long Activity, as the phone does. */
function open(item: BotItem, events: readonly BotItemEvent[]) {
  shown.item = item
  shown.events = [...events]
  const view = fakeScrollView()
  act(() => {
    tree = create(
      createElement(MobileBotItemPage, {
        client: null,
        hostKey: 'host',
        hostId: 'host',
        bot: {
          id: 'bot-a',
          name: 'Bot builder',
          folderWorkspaceId: 'fw',
          agent: 'claude',
          avatar: null
        },
        uid: item.uid,
        reads: 0,
        online: true,
        hostName: 'Studio Mac',
        onBack: () => {},
        setSheet: () => {},
        onOpenChat: () => {},
        onOpenWorker: () => {},
        onOpenFile: () => {},
        onCommentBoxHeight: () => {},
        stepper: null,
        showToast: () => {}
      }),
      { createNodeMock: (element) => (element.type === 'ScrollView' ? view : null) }
    )
  })
  const scroll = tree!.root.find((node) => isHost(node, 'ScrollView'))
  view.contentHeight = CONTENT_HEIGHT
  act(() => {
    scroll.props.onLayout({ nativeEvent: { layout: { height: VIEW_HEIGHT } } })
    scroll.props.onContentSizeChange(400, CONTENT_HEIGHT)
  })
  return view
}

it('opens at the end of Activity, where the waiting question was asked, with its answer card up', () => {
  const view = open(needsYou, [askEvent])

  // The card is docked, so this is the open the owner makes to answer.
  expect(tree!.root.findAll((node) => isHost(node, 'MobileNativeChatAsk'))).toHaveLength(1)
  expect(view.y).toBe(CONTENT_HEIGHT - VIEW_HEIGHT)
})
