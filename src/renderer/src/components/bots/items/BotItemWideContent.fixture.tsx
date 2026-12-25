import { useEffect, useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import type { AgentSessionStatusEvent } from '../../../../../shared/agent-session/agent-session-wire'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { BotItemBody } from './BotItemView'

// A reply holding everything that can be wider than the page, opened out of the waiting card.
const AT = new Date(2026, 10, 20, 15, 56).getTime()
const CHAT = 'chat-home'
const bot = { ...fixtureCos, name: 'Garden helper' }
const QUESTION =
  'Set it up like this, and make a test bed called `north-bed/seedlings-test-schedule`?'
const CONTEXT = `**1. The helper creates the schedule.**
\`\`\`
garden schedules create --bed 'North bed' --name 'Morning watering' \\
  --on 'sensor.reading where="soil.moisture = low" where="weather.forecast = dry and warm all week"' \\
  --note 'Water the seedlings first ...'
\`\`\`

| Garden runs | Why |
|---|---|
| \`garden sensors list --bed north-bed/seedlings\` | Checks that the sensor answers. If not, it stops here |
| \`garden api --method POST beds/north-bed/seedlings/schedules/<number>/tests\` | Sends a test reading, which proves that it works |

To undo it, run \`garden api --method DELETE beds/north-bed/seedlings/schedules/<number>/readings\`.

The guide is at https://example.com/${'planting-calendar-'.repeat(6)}end, under ${'watering_table_'.repeat(6)}.

@/home/me/agent-session-attachments/0f8b2c1e-7a34-4d52-9c61-3e5d7b9a1c20/${'spring_planting_calendar_'.repeat(4)}.md`

const comment: BotItemEvent = {
  id: 'e1',
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { text: 'Which commands does this run?' },
  at: AT
}
const reply: BotItemEvent = {
  id: 'e2',
  kind: 'commented',
  actor: { kind: 'bot', botId: bot.id, chatId: CHAT },
  data: {
    text: CONTEXT,
    ask: {
      context: CONTEXT,
      questions: [
        {
          prompt: QUESTION,
          options: [{ label: 'Yes, set it up' }, { label: 'Not now' }],
          recommended: 0
        }
      ]
    }
  },
  at: AT + 120_000
}

type SessionStatus = Extract<AgentSessionStatusEvent, { type: 'status' }>['session']
const replying: Partial<SessionStatus> = {
  sessionId: CHAT,
  hostExecutionOwned: true,
  status: 'working',
  replyItemEvents: [comment.id]
}

function stubRunningReply(): void {
  const runtime = window.api.runtime
  const subscribe = runtime.subscribe.bind(runtime)
  runtime.subscribe = async (request, onResponse) => {
    if (request.method !== 'agentSession.subscribeStatus') {
      return subscribe(request, onResponse)
    }
    const publish = (event: AgentSessionStatusEvent): void =>
      onResponse({ id: 'fixture', ok: true, result: event, _meta: { runtimeId: 'fixture' } })
    setTimeout(() => {
      publish({ type: 'snapshot', sessions: [] })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the waiting card reads only these fields.
      publish({ type: 'status', session: replying as SessionStatus })
    })
    return { unsubscribe: () => {}, sendBinary: () => {} }
  }
}

let showReply: () => void = () => {}

function WideReply(): React.JSX.Element {
  const [replied, setReplied] = useState(false)
  useEffect(() => {
    showReply = () => setReplied(true)
  }, [])
  const item: BotItem = {
    ...makeTestBotItem(12, {
      title: 'Water the north bed',
      owner: { botId: bot.id, name: bot.name },
      status: replied ? 'needs_you' : 'working',
      question: replied ? { eventId: reply.id, text: QUESTION } : null,
      // Another year, so its date is written with the year.
      createdAt: new Date(2025, 10, 20, 15, 56).getTime()
    }),
    commentMail: { eventId: comment.id, sessionId: CHAT, read: true }
  }
  return (
    <div data-fixture-panel="" className="flex h-[900px] flex-col bg-sidebar">
      <BotItemBody
        bot={bot}
        item={item}
        view={{
          item,
          events: replied ? [comment, reply] : [comment],
          eventsRead: true,
          refreshed: true,
          hasEarlier: false,
          failed: false,
          deleted: false,
          loadEarlier: () => {},
          retry: () => {}
        }}
      />
    </div>
  )
}

async function untilShown(frame: HTMLElement, selector: string): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!frame.querySelector(selector)) {
    if (Date.now() > deadline) {
      throw new Error(`Nothing matched ${selector}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  await new Promise((resolve) => setTimeout(resolve, 400))
}

export const openedReply = defineFixture({
  width: 340,
  setup: stubRunningReply,
  render: () => <WideReply />,
  interact: async (frame) => {
    await untilShown(frame, '[role=status] [aria-hidden=false]')
    showReply()
    await untilShown(frame, `[data-bot-item-comment-id="${reply.id}"]`)
  }
})
