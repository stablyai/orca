import { createElement, Profiler, useCallback, useState, type ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { BotItemsOwnerList } from '../../../src/shared/rpc-contract/bots-items-params'
import { makeTestBotItem } from '../../../src/shared/bots/bot-item.test-fixture'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { createOrcaQueryClient } from '../query/orca-query-client'
import { MobileBotGroupItems } from './MobileBotGroupItems'
import { holdNeedsYouAnswer } from './items/needs-you-held-answers'
import { needsYouAskKey, needsYouItemKey, type PhoneAsk } from './items/phone-needs-you-asks'

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  ScrollView: 'ScrollView',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  AppState: { addEventListener: () => ({ remove() {} }) },
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../hooks/use-now', () => ({ useNow: () => 100 }))
vi.mock('../navigation/route-handoff', () => ({ useRouteHandoff: () => ({}) }))
vi.mock('../components/bottom-drawer/bottom-drawer-modal-host', () => ({
  BottomDrawerModalHost: ({ children }: { children: ReactNode }) => children
}))
vi.mock('../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ children }: { children: ReactNode }) => children,
  OptionPager: ({
    pager,
    main,
    page
  }: {
    pager: { page: string | null }
    main: ReactNode
    page: ReactNode
  }) => (pager.page ? page : main),
  useOptionPager: () => {
    const [page, setPage] = useState<string | null>(null)
    const close = useCallback(() => setPage(null), [])
    return { page, open: setPage, close, forget: close }
  }
}))
vi.mock('../components/nav-bar/SheetHeader', () => ({
  SheetHeader: ({
    subtitle,
    trailingButtons,
    trailing
  }: {
    subtitle?: string
    trailingButtons?: ReactNode
    trailing?: { label: string; onPress: () => void }
  }) =>
    createElement(
      'Header',
      { subtitle },
      subtitle,
      trailingButtons,
      trailing && createElement('Button', { label: trailing.label, onPress: trailing.onPress })
    )
}))
vi.mock('../components/nav-bar/NavBarButton', () => ({
  NavBarButton: (props: { accessibilityLabel: string; onPress: () => void; active?: boolean }) =>
    createElement('Button', props)
}))
vi.mock('../components/feedback/TransientToast', () => {
  // Stable, as the real one is: a new one each render would send held answers.
  const showToast = () => {}
  return { TransientToast: () => null, useTransientToast: () => ({ message: null, showToast }) }
})
vi.mock('../components/feedback/MobileStateView', () => ({
  MobileNoMatchState: ({ message }: { message: string }) => createElement('Text', {}, message),
  MobileStateView: ({
    title,
    action
  }: {
    title: string
    action?: { label: string; onPress: () => void } | null
  }) =>
    createElement(
      'State',
      {},
      title,
      action && createElement('Button', { label: action.label, onPress: action.onPress })
    ),
  MobileLoadErrorState: () => null,
  MobileOfflineState: () => null
}))
vi.mock('../components/list/ListGroup', () => ({
  ListGroup: ({ children }: { children: ReactNode }) => children,
  ListRow: ({
    title,
    accessory,
    selected,
    onPress
  }: {
    title: string
    accessory?: ReactNode
    selected?: boolean
    onPress?: () => void
  }) => createElement('Row', { title, selected, onPress }, title, accessory),
  SectionHeader: () => null,
  LIST_ROW_PADDING: 12
}))
vi.mock('../components/controls/MobileSwitch', () => ({
  MobileSwitch: ({ onValueChange }: { onValueChange: (value: boolean) => void }) =>
    createElement('Switch', { onValueChange, accessibilityLabel: 'Needs you only' })
}))
vi.mock('./MobileBotAvatar', () => ({ MobileBotAvatar: () => null }))
vi.mock('./MobileBotFaceStack', () => ({ MobileBotFaceStack: () => null }))
vi.mock('./items/MobileBotItemsTab', () => ({
  ReadFailed: ({ onRetry }: { onRetry: () => void }) =>
    createElement('Button', { label: 'Retry', onPress: onRetry }),
  ItemGroup: () => null
}))
vi.mock('./items/MobileBotNeedsYouGroup', () => ({
  MobileBotNeedsYouGroup: ({
    asks,
    ownerOf,
    items,
    renderItem
  }: {
    asks: PhoneAsk[]
    ownerOf?: (ask: PhoneAsk) => { name: string; source?: string } | undefined
    items: { uid: string; title: string }[]
    renderItem: (item: unknown, answers: () => ReactNode) => ReactNode
  }) =>
    createElement(
      'Asks',
      { asks },
      asks
        .map((ask) => `${ask.title}${ownerOf?.(ask)?.source ? `@${ownerOf(ask)!.source}` : ''}`)
        .join(','),
      items.map((item) => renderItem(item, () => null))
    )
}))
vi.mock('./items/MobileBotItemRow', () => ({
  MobileBotItemRow: ({
    item,
    owner
  }: {
    item: { title: string }
    owner?: { name: string; source?: string }
  }) => createElement('Item', {}, `${item.title}${owner?.source ? `@${owner.source}` : ''}`)
}))
vi.mock('./items/MobileBotItemPage', () => ({ MobileBotItemPage: () => null }))
vi.mock('./items/MobileBotItemSheets', () => ({ MobileBotItemSheets: () => null }))
vi.mock('../session/native-chat/input/prompts/use-mobile-paired-server-asks', () => ({
  useMobilePairedServerAsks: () => ({ open: [] })
}))
vi.mock('./connectors/phone-connector-needs', () => ({ usePhoneConnectorNeeds: () => [] }))
vi.mock('./items/use-phone-chat-prompts', () => {
  const noPrompt = () => undefined
  return { useChatPrompts: () => noPrompt }
})
vi.mock('./items/use-bot-item-moves', () => ({
  useBotItemMoves: () => ({ move() {}, snooze() {} })
}))
vi.mock('./items/use-phone-bot-item-walk', () => ({
  usePhoneBotItemWalk: () => ({ shown: () => null, open() {} })
}))
vi.mock('./use-mobile-bot-group-item-openers', () => ({
  useMobileBotGroupItemOpeners: () => ({ chat() {}, worker() {} })
}))
vi.mock('./items/bot-item-file-open', () => ({ openBotItemFile() {} }))

let renderer: ReactTestRenderer
const client = createFakeRpcClient()
const bot = {
  id: 'bot-a',
  name: 'Example agent',
  hostId: 'local',
  folder: 'example',
  folderWorkspaceId: 'fixture',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null
}
const group = {
  id: 'group',
  name: 'Example group',
  hostId: 'local',
  revision: 1,
  folder: 'fixture',
  folderWorkspaceId: 'fixture',
  createdAt: 1,
  members: [{ botId: 'bot-a', sessionId: 'room' }],
  replyMode: { kind: 'mentions' }
}
const planned = makeTestBotItem(1, {
  status: 'planned',
  chat: { kind: 'chat', id: 'room', title: 'Example group' }
})
let askNotice = 0
const reads = () => ({ rooms: 0, all: 0, bots: {}, asks: { all: askNotice, bots: {} } })
const props = () => ({
  visible: true,
  onClose() {},
  client,
  groupId: 'group',
  hostId: 'local',
  bots: [bot],
  reads: reads(),
  memberIds: { current: [] },
  online: true,
  hostName: 'Example host',
  onOpenRoom() {}
})
const response = (result: unknown) => ({ id: '1', ok: true as const, result })
const flush = async () => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}
const request = (method: string) => client.requests.findLast((item) => item.method === method)!
const text = () => JSON.stringify(renderer.toJSON())
const tree = (chats: unknown[] = []) => ({ chats, workspaceChats: {} })
let queryClient = createOrcaQueryClient()
// The page document's query cache, which keeps each member's last list.
const inDocument = (element: ReactNode) =>
  createElement(QueryClientProvider, { client: queryClient }, element)
afterEach(() => {
  act(() => renderer?.unmount())
  queryClient.clear()
  queryClient = createOrcaQueryClient()
  client.requests.length = 0
  askNotice = 0
})

it('withholds the drawer empty claim until the ask refresh succeeds, and Retry recovers it', async () => {
  await act(async () => {
    renderer = create(inDocument(createElement(MobileBotGroupItems, props())))
  })
  await act(async () => {
    request('bots.groups.list').resolve(response({ groups: [group] }))
  })
  await flush()
  await act(async () => {
    request('bots.items.owner.list').resolve(
      response({ items: [planned], counts: {}, seenEventId: 'e10' })
    )
    request('bots.chatTree').resolve(response(tree()))
  })
  await flush()
  expect(text()).toContain('Nothing needs you in {{group}}')
  act(() => renderer.root.findByProps({ accessibilityLabel: 'Filter items' }).props.onPress())
  act(() =>
    renderer.root.findByProps({ accessibilityLabel: 'Needs you only' }).props.onValueChange(true)
  )
  act(() => renderer.root.findByProps({ label: 'Done' }).props.onPress())
  expect(text()).toContain('Nothing needs you in {{group}}')
  askNotice = 1
  await act(async () => {
    renderer.update(inDocument(createElement(MobileBotGroupItems, props())))
  })
  expect(text()).not.toContain('Nothing needs you')
  act(() => renderer.root.findByProps({ accessibilityLabel: 'Filter items' }).props.onPress())
  act(() =>
    renderer.root.findByProps({ accessibilityLabel: 'Needs you only' }).props.onValueChange(false)
  )
  act(() => renderer.root.findByProps({ label: 'Done' }).props.onPress())
  expect(text()).not.toContain('Nothing needs you')
  act(() => renderer.root.findByProps({ accessibilityLabel: 'Filter items' }).props.onPress())
  act(() =>
    renderer.root.findByProps({ accessibilityLabel: 'Needs you only' }).props.onValueChange(true)
  )
  act(() => renderer.root.findByProps({ label: 'Done' }).props.onPress())
  await act(async () => {
    request('bots.chatTree').resolve({
      id: '1',
      ok: false,
      error: { code: 'unavailable', message: 'offline' }
    })
  })
  await flush()
  expect(text()).not.toContain('Nothing needs you')
  act(() => renderer.root.findByProps({ label: 'Retry' }).props.onPress())
  await flush()
  await act(async () => {
    request('bots.groups.list').resolve(response({ groups: [group] }))
    request('bots.items.owner.list').resolve(
      response({ items: [planned], counts: {}, seenEventId: 'e10' })
    )
    request('bots.chatTree').resolve(
      response(
        tree([
          {
            chatId: 'room',
            title: 'Example question',
            origin: 'side',
            live: 'needs-you',
            lastActiveAt: 1,
            unread: false,
            closed: false,
            running: [],
            runningTotal: 0,
            finished: [],
            finishedTotal: 0,
            failedTotal: 0
          }
        ])
      )
    )
  })
  await flush()
  expect(text()).toContain('Example question')
  expect(text()).not.toContain('Nothing needs you')
})

it.each([false, true])(
  'waits for a rejoined member before showing an empty claim (needs you: %s)',
  async (filter) => {
    const second = { ...bot, id: 'bot-b', name: 'Example second' }
    const both = { ...group, members: [...group.members, { botId: 'bot-b', sessionId: 'room-b' }] }
    let rooms = 0
    const commits: string[] = []
    const draw = () =>
      createElement(
        Profiler,
        {
          id: 'drawer',
          onRender: () => {
            if (renderer) {
              commits.push(text())
            }
          }
        },
        createElement(MobileBotGroupItems, {
          ...props(),
          bots: [bot, second],
          reads: { ...reads(), rooms }
        })
      )
    const resolveMember = (id: string, chats: unknown[] = []) => {
      const matching = (method: string) =>
        client.requests.findLast(
          (entry) =>
            entry.method === method &&
            BotItemsOwnerList.pick({ botId: true }).safeParse(entry.args[1]).data?.botId === id
        )!
      matching('bots.items.owner.list').resolve(
        response({
          items: [
            makeTestBotItem(id === 'bot-b' ? 2 : 1, {
              status: 'planned',
              owner: { botId: id, name: id === 'bot-b' ? 'Example second' : 'Example agent' },
              chat: { kind: 'chat', id: id === 'bot-b' ? 'room-b' : 'room', title: 'Example group' }
            })
          ],
          counts: {},
          seenEventId: 'e10'
        })
      )
      matching('bots.chatTree').resolve(response(tree(chats)))
    }
    await act(async () => {
      renderer = create(inDocument(draw()))
    })
    await act(async () => {
      request('bots.groups.list').resolve(response({ groups: [both] }))
    })
    await flush()
    await act(async () => {
      resolveMember('bot-a')
      resolveMember('bot-b')
    })
    await flush()
    expect(text()).toContain('Nothing needs you')
    if (filter) {
      act(() => renderer.root.findByProps({ accessibilityLabel: 'Filter items' }).props.onPress())
      act(() =>
        renderer.root
          .findByProps({ accessibilityLabel: 'Needs you only' })
          .props.onValueChange(true)
      )
      act(() => renderer.root.findByProps({ label: 'Done' }).props.onPress())
    }
    rooms = 1
    await act(async () => {
      renderer.update(inDocument(draw()))
    })
    await act(async () => {
      request('bots.groups.list').resolve(
        response({ groups: [{ ...both, members: [both.members[1]], formerSessionIds: ['room'] }] })
      )
    })
    expect(text()).toContain('Nothing needs you')
    rooms = 2
    await act(async () => {
      renderer.update(inDocument(draw()))
    })
    commits.length = 0
    await act(async () => {
      request('bots.groups.list').resolve(response({ groups: [both] }))
    })
    expect(commits.length).toBeGreaterThan(0)
    expect(commits[0]).not.toContain('Nothing needs you')
    expect(text()).not.toContain('Nothing needs you')
    await act(async () => {
      resolveMember('bot-a', [
        {
          chatId: 'room',
          title: 'Example question',
          origin: 'side',
          live: 'needs-you',
          lastActiveAt: 1,
          unread: false,
          closed: false,
          running: [],
          runningTotal: 0,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        }
      ])
    })
    await flush()
    expect(text()).toContain('Example question')
    expect(text()).not.toContain('Nothing needs you')
  }
)

it('hides a group ask answered under the key its row answers with', async () => {
  await act(async () => {
    renderer = create(inDocument(createElement(MobileBotGroupItems, props())))
  })
  await act(async () => {
    request('bots.groups.list').resolve(response({ groups: [group] }))
  })
  await flush()
  await act(async () => {
    request('bots.items.owner.list').resolve(
      response({ items: [planned], counts: {}, seenEventId: 'e10' })
    )
    request('bots.chatTree').resolve(
      response(
        tree([
          {
            chatId: 'room',
            title: 'Example question',
            origin: 'side',
            live: 'needs-you',
            lastActiveAt: 1,
            unread: false,
            closed: false,
            running: [],
            runningTotal: 0,
            finished: [],
            finishedTotal: 0,
            failedTotal: 0
          }
        ])
      )
    )
  })
  await flush()
  const asks: PhoneAsk[] = renderer.root.findAll((node) => Array.isArray(node.props.asks))[0]!.props
    .asks
  const [ask] = asks
  let held = { undo: () => false }
  act(() => {
    held = holdNeedsYouAnswer(needsYouAskKey(ask), async () => null)
  })
  expect(text()).not.toContain('Example question')
  act(() => {
    expect(held.undo()).toBe(true)
  })
  expect(text()).toContain('Example question')
})

it('keeps the group header needs-you count aligned with filtered rows during held item answers', async () => {
  const needsYouItem = makeTestBotItem(2, {
    status: 'needs_you',
    chat: { kind: 'chat', id: 'room', title: 'Example group' },
    question: { eventId: 'e5', text: 'Ship it?' }
  })
  await act(async () => {
    renderer = create(inDocument(createElement(MobileBotGroupItems, props())))
  })
  await act(async () => {
    request('bots.groups.list').resolve(response({ groups: [group] }))
  })
  await flush()
  await act(async () => {
    request('bots.items.owner.list').resolve(
      response({ items: [needsYouItem, planned], counts: {}, seenEventId: 'e10' })
    )
    request('bots.chatTree').resolve(response(tree()))
  })
  await flush()
  expect(text()).toContain('{{count}} needs you')
  let held = { undo: () => false }
  act(() => {
    held = holdNeedsYouAnswer(needsYouItemKey(needsYouItem), async () => null)
  })
  expect(text()).not.toContain('{{count}} needs you')
  act(() => {
    expect(held.undo()).toBe(true)
  })
  expect(text()).toContain('{{count}} needs you')
})

it('scopes to the group by default and shows outside group and Home Chat sources under Everywhere', async () => {
  const cinderGroup = {
    ...group,
    id: 'cinder',
    name: 'Cinder',
    members: [{ botId: 'bot-a', sessionId: 'room-cinder' }]
  }
  const cinderDecision = makeTestBotItem(19, {
    status: 'needs_you',
    title: 'Rotate staging API keys',
    chat: { kind: 'chat', id: 'room-cinder', title: 'Cinder' }
  })
  await act(async () => {
    renderer = create(inDocument(createElement(MobileBotGroupItems, props())))
  })
  await act(async () => {
    request('bots.groups.list').resolve(response({ groups: [group, cinderGroup] }))
  })
  await flush()
  const scopedReq = request('bots.items.owner.list')
  expect(scopedReq.args[1]).toMatchObject({ botId: 'bot-a', chatId: 'room' })
  await act(async () => {
    scopedReq.resolve(
      response({ items: [planned, cinderDecision], counts: {}, seenEventId: 'e10' })
    )
    request('bots.chatTree').resolve(
      response(
        tree([
          {
            chatId: 'home-a',
            title: 'Home Chat',
            origin: 'home',
            live: 'needs-you',
            lastActiveAt: 2,
            unread: false,
            closed: false,
            running: [],
            runningTotal: 0,
            finished: [],
            finishedTotal: 0,
            failedTotal: 0
          },
          {
            chatId: 'room',
            title: 'Harbor question',
            origin: 'side',
            live: 'needs-you',
            lastActiveAt: 1,
            unread: false,
            closed: false,
            running: [],
            runningTotal: 0,
            finished: [],
            finishedTotal: 0,
            failedTotal: 0
          }
        ])
      )
    )
  })
  await flush()
  expect(text()).toContain('Harbor question')
  expect(text()).not.toContain('Home Chat')
  expect(text()).not.toContain('Rotate staging API keys')
  expect(renderer.root.findByProps({ accessibilityLabel: 'Filter items' }).props.active).toBe(false)

  // Switch scope to Everywhere via the filter sheet.
  act(() => renderer.root.findByProps({ accessibilityLabel: 'Filter items' }).props.onPress())
  act(() => renderer.root.findByProps({ title: 'Everywhere' }).props.onPress())
  act(() => renderer.root.findByProps({ label: 'Done' }).props.onPress())
  await flush()
  const allReq = request('bots.items.owner.list')
  expect(allReq.args[1]).not.toHaveProperty('chatId')
  expect(allReq.args[1]).not.toHaveProperty('chatIds')
  await act(async () => {
    allReq.resolve(response({ items: [planned, cinderDecision], counts: {}, seenEventId: 'e10' }))
  })
  await flush()
  expect(renderer.root.findByProps({ accessibilityLabel: 'Filter items' }).props.active).toBe(true)
  expect(text()).toContain('Harbor question')
  expect(text()).toContain('Home Chat@Home Chat')
  expect(text()).toContain('Rotate staging API keys@Cinder')
})

it('keeps its page while a pushed screen hides the sheet, and starts over when reopened', async () => {
  const draw = async (opened: boolean, visible: boolean) =>
    act(async () => {
      renderer.update(
        inDocument(createElement(MobileBotGroupItems, { ...props(), opened, visible }))
      )
    })
  const onFilter = () => renderer.root.findAllByProps({ label: 'Done' }).length > 0
  await act(async () => {
    renderer = create(inDocument(createElement(MobileBotGroupItems, props())))
  })
  act(() => renderer.root.findByProps({ accessibilityLabel: 'Filter items' }).props.onPress())
  await draw(true, false)
  await draw(true, true)
  expect(onFilter()).toBe(true)
  await draw(false, false)
  await draw(true, true)
  expect(onFilter()).toBe(false)
})
