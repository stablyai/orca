import { useContext, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotGroupTranscript } from '../../../src/shared/bots/bot-group-transcript'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { MobileBotGroupTranscript } from './MobileBotGroupTranscript'
import { MobileBotGroupReaderContext } from './mobile-bot-group-reader-context'

const scrolledTo = vi.hoisted(() => vi.fn())
const platform = vi.hoisted(() => ({ OS: 'ios', select: (o: Record<string, unknown>) => o.ios }))

vi.mock('react-native', () => ({
  Text: 'Text',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Platform: platform,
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
  platform.OS = 'ios'
  vi.useRealTimers()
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

function openRoom(height = 1_000) {
  let reader = { away: false, holdTail: () => () => {} }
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
    /** Opens a discussion; what it returns closes it. */
    open: () => {
      let close = () => {}
      act(() => {
        close = reader.holdTail()
      })
      return close
    },
    touch: () => act(() => page().onTouchMove()),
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
  room.resize(height)
  room.scroll(Math.max(0, height - 600), height)
  return room
}

it('follows new messages again once every discussion opened at the end is closed there', () => {
  const room = openRoom()
  const [closeFirst, closeSecond] = [room.open(), room.open()]
  room.resize(1_300)
  expect(room.reader().away).toBe(true)
  act(closeFirst)
  room.resize(1_000)
  expect(room.reader().away).toBe(true)
  act(closeSecond)
  room.resize(1_000)
  expect(room.reader().away).toBe(false)
  expect(room.follows()).toBe(true)
})

it('does not scroll away a discussion opened in a room shorter than the screen', () => {
  const room = openRoom(300)
  room.open()
  room.resize(500)
  expect(room.follows()).toBe(false)
})

it('stays where the reader scrolled up to when they open and close a discussion there', () => {
  const room = openRoom()
  room.drag(100, 1_000)
  const close = room.open()
  room.resize(1_300)
  act(close)
  room.resize(1_000)
  expect(room.reader().away).toBe(true)
  expect(room.follows()).toBe(false)
})

it('follows again on the web when a fling reaches the end long after the touch', () => {
  platform.OS = 'web'
  vi.useFakeTimers()
  const room = openRoom()
  room.touch()
  room.scroll(100, 1_000)
  expect(room.reader().away).toBe(true)
  for (const offset of [200, 300, 400]) {
    vi.advanceTimersByTime(200)
    room.scroll(offset, 1_000)
  }
  expect(room.reader().away).toBe(false)
})
