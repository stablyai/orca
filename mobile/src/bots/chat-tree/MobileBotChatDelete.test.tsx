import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { BotChatTreeChat } from '../../../../src/shared/bots/bot-chat-tree'
import { MobileBotChatMenu } from './MobileBotChatDelete'

vi.mock('react-native', () => ({ View: 'View' }))
vi.mock('lucide-react-native', () => ({
  ArrowUpRight: 'ArrowUpRight',
  Pin: 'Pin',
  PinOff: 'PinOff',
  Trash2: 'Trash2'
}))
vi.mock('../../components/nav-bar/PullDownMenu', () => ({ PullDownMenu: () => null }))
vi.mock('../../session/native-chat/agent-session/mobile-structured-agent-session-rpc', () => ({}))
vi.mock('../../worktree/execution-hosts/use-route-capability', () => ({}))
vi.mock('./use-mobile-bot-chat-pin', () => ({}))

const chat = (pinned: boolean): BotChatTreeChat => ({
  chatId: 'a',
  title: 'Release notes',
  origin: 'side',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0,
  pinned
})

it.each([
  [false, 'Pin'],
  [true, 'Unpin']
])('offers a screen reader the pin change by name (pinned: %s)', (pinned, label) => {
  const changed: string[] = []
  let tree: ReactTestRenderer | undefined
  act(() => {
    tree = create(
      <MobileBotChatMenu
        chat={chat(pinned)}
        onOpen={() => {}}
        actions={{ pinChat: ({ chatId }) => void changed.push(chatId) }}
      >
        {(row) => createElement('row', row)}
      </MobileBotChatMenu>
    )
  })
  const row = tree!.root.find((node) => String(node.type) === 'row')
  expect(row.props.accessibilityActions).toEqual([{ name: 'pin', label }])
  row.props.onAccessibilityAction({ nativeEvent: { actionName: 'pin' } })
  expect(changed).toEqual(['a'])
})
