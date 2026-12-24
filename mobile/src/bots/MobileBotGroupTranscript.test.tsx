import { useContext, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotGroupTranscript } from '../../../src/shared/bots/bot-group-transcript'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileBotGroupTranscript } from './MobileBotGroupTranscript'
import { MobileBotGroupReaderContext } from './mobile-bot-group-reader-context'

const scrolledTo = vi.hoisted(() => vi.fn())

vi.mock('react-native', () => ({
  Text: 'Text',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 }
}))
vi.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }: { children: ReactNode }) => children
}))
vi.mock('../theme/themed-styles', () => ({
  themedStyleSheet: () => ({}),
  useThemedStyles: () => ({})
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../session/native-chat/transcript/viewport/mobile-native-chat-pinch-zoom', () => ({
  MobileNativeChatPinchZoom: ({ children }: { children: ReactNode }) => children,
  useMobileNativeChatPinchGesture: () => ({ fontScale: 1, pinchGesture: null })
}))
vi.mock('../session/native-chat/transcript/messages/mobile-native-chat-message-styles', () => ({
  scaledType: () => ({})
}))
vi.mock('../session/native-chat/lower-region/MobileNativeChatFloatingControls', () => ({
  MobileNativeChatFloatingControls: () => null
}))
vi.mock('../session/native-chat/transcript/viewport/MobileNativeChatEmptyStateView', () => ({
  MobileNativeChatEmptyStateView: () => null
}))
vi.mock(
  '../session/native-chat/transcript/message-actions/MobileNativeChatRowOverlaysHost',
  () => ({
    MobileNativeChatRowOverlaysHost: ({ children }: { children: ReactNode }) => children
  })
)
vi.mock('./mobile-bot-group-styles', () => ({ groupStylesSheet: {} }))
vi.mock('./MobileBotFaceStack', () => ({ MobileBotFaceStack: () => null }))

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  scrolledTo.mockReset()
})

const client: RpcClient = {
  sendRequest: vi.fn(),
  subscribe: () => () => {},
  getState: () => 'connected',
  getReconnectAttempt: () => 0,
  getLastConnectedAt: () => null,
  updateTerminalSubscriptionViewport: () => {},
  onStateChange: () => () => {},
  notifyForeground: () => {},
  close: () => {}
}

const data: BotGroupTranscript = {
  group: {
    id: 'room',
    name: 'Room',
    hostId: 'local',
    revision: 1,
    folder: 'room',
    folderWorkspaceId: '',
    createdAt: 1,
    members: [],
    replyMode: { kind: 'all' }
  },
  messages: [
    {
      id: 'post',
      groupId: 'room',
      sequence: 1,
      author: { kind: 'owner' },
      text: 'When do we ship?',
      createdAt: 1,
      turns: []
    }
  ],
  hasEarlier: false
}

function openRoom() {
  let reader = { away: false, leaveTail: () => {} }
  const Reader = () => {
    reader = useContext(MobileBotGroupReaderContext)
    return null
  }
  act(() => {
    renderer = create(
      <MobileBotGroupTranscript client={client} roomId="room" data={data} members={[]}>
        {() => <Reader />}
      </MobileBotGroupTranscript>,
      { createNodeMock: () => ({ scrollTo: scrolledTo, scrollToEnd: scrolledTo }) }
    )
  })
  const page = () => renderer!.root.find(({ type }) => String(type) === 'ScrollView').props
  const metrics = (offset: number, height: number) => ({
    nativeEvent: {
      contentOffset: { y: offset },
      contentSize: { height },
      layoutMeasurement: { height: 600 }
    }
  })
  const room = {
    reader: () => reader,
    resize: (height: number) => act(() => page().onContentSizeChange(400, height)),
    scroll: (offset: number, height: number) => act(() => page().onScroll(metrics(offset, height))),
    drag: (offset: number, height: number) =>
      act(() => {
        page().onScrollBeginDrag()
        page().onScroll(metrics(offset, height))
        page().onMomentumScrollEnd(metrics(offset, height))
      }),
    follows: () => {
      scrolledTo.mockReset()
      room.resize(9_000)
      return scrolledTo.mock.calls.length > 0
    }
  }
  act(() => page().onLayout({ nativeEvent: { layout: { height: 600 } } }))
  room.resize(1_000)
  room.scroll(400, 1_000)
  return room
}

it('follows new messages again once a discussion opened at the end is closed there', () => {
  const room = openRoom()
  act(() => room.reader().leaveTail())
  room.resize(1_300)
  expect(room.reader().away).toBe(true)
  room.resize(1_000)
  expect(room.reader().away).toBe(false)
  expect(room.follows()).toBe(true)
})

it('stays where the reader scrolled up to when they open and close a discussion there', () => {
  const room = openRoom()
  room.drag(100, 1_000)
  act(() => room.reader().leaveTail())
  room.resize(1_300)
  room.resize(1_000)
  expect(room.reader().away).toBe(true)
  expect(room.follows()).toBe(false)
})
