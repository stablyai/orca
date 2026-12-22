// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { botItemQuestionShape, type BotItemAsk } from '../../../../../shared/bots/bot-item-ask'
import { NativeChatPinnedBotQuestions } from './NativeChatPinnedBotQuestions'

const QUESTION = 'CSV or JSON for the export default?'
const ask: BotItemAsk = {
  questions: [{ prompt: QUESTION, options: [{ label: 'CSV' }, { label: 'JSON' }] }]
}
const item = makeTestBotItem(7, {
  title: 'Export default',
  status: 'needs_you',
  chat: { id: 'pip-home', kind: 'home', title: 'Home Chat' },
  question: { eventId: 'e70', text: QUESTION, decisions: botItemQuestionShape({ ask }).decisions },
  lastEventId: 'e70',
  othersLastEventId: 'e70'
})
const events: BotItemEvent[] = [
  {
    id: 'e70',
    kind: 'commented',
    actor: { kind: 'bot', botId: 'pip', chatId: 'pip-home' },
    data: { text: QUESTION, ask },
    at: 0
  }
]
const bot = makeTestBot({ id: 'pip', chatSessionId: 'pip-home' })

const host = vi.hoisted((): { botDown: boolean; chatDown: boolean; sent: string[] } => ({
  botDown: false,
  chatDown: false,
  sent: []
}))

vi.mock('@/components/bots/items/use-bot-items', () => ({
  useBotItems: () => ({ read: { items: [item] } })
}))
vi.mock('@/components/bots/items/use-bot-item-view', () => ({
  useBotItemView: () => ({ item, events, eventsRead: true })
}))
vi.mock('@/components/bots/items/use-bot-item-pending-comments', () => ({
  useBotItemPendingComments: () => ({
    shown: [],
    send: (text: string) => host.sent.push(text),
    retry: () => {},
    discard: () => {}
  })
}))
vi.mock('@/lib/bot-host-views', () => ({ useBotHostOffline: () => host.botDown }))
vi.mock('../host-access/use-native-chat-host-outage', () => ({
  useNativeChatHostOutage: () => (host.chatDown ? { kind: 'down' } : null)
}))

afterEach(() => {
  cleanup()
  host.sent = []
  host.botDown = false
  host.chatDown = false
})

function dock(): React.JSX.Element {
  return (
    <TooltipProvider>
      <NativeChatPinnedBotQuestions
        bot={bot}
        chat={{ sessionId: 'pip-home', target: { kind: 'local' } }}
        focusComposer={() => {}}
      />
    </TooltipProvider>
  )
}

it.each(['botDown', 'chatDown'] as const)(
  'keeps the pinned question while the host is down (%s), and sends the pick only once it is back',
  (signal) => {
    host[signal] = true
    const view = render(dock())
    expect(screen.getByText(QUESTION)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /CSV/ }))
    expect(host.sent).toEqual([])

    host[signal] = false
    view.rerender(dock())
    fireEvent.click(screen.getByRole('button', { name: /CSV/ }))
    expect(host.sent).toEqual(['CSV'])
  }
)
