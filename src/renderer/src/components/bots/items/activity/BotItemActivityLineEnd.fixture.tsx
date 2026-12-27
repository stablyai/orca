import { useEffect, useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../../component-fixtures/fixture-bot-panel'
import type { AgentSessionStatusEvent } from '../../../../../../shared/agent-session/agent-session-wire'
import { makeTestBotItem } from '../../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent, BotItemLinkView } from '../../../../../../shared/bots/items/bot-items'
import { BotItemActivityList } from './BotItemActivityList'

// Where the line joining an item's entries ends, for each kind of last entry.
const AT = new Date(2026, 10, 20, 15, 56).getTime()
const minutes = (n: number): number => AT + n * 60_000
const CHAT = 'chat-home'
const bot = { ...fixtureCos, name: 'Release helper' }
const item = makeTestBotItem(941, {
  title: 'Prepare the release notes',
  owner: { botId: bot.id, name: bot.name },
  status: 'working'
})
const by = { kind: 'bot' as const, botId: bot.id, chatId: CHAT }
const orca = { kind: 'orca' as const, why: 'usage-limit' }

const TWO_LINES =
  'Compare the draft release notes with every merged change since the last release, then list what is missing'

const worker = (title: string, at: number): BotItemLinkView => ({
  kind: 'dispatch',
  ref: `ctx_${at}`,
  latest: null,
  title,
  state: 'working',
  agent: 'codex',
  host: null,
  startedAt: minutes(at),
  settledAt: null,
  report: null,
  pr: null
})

const question: BotItemEvent = {
  id: 'e1',
  kind: 'commented',
  actor: by,
  data: { text: 'Should the notes cover the small fixes too?' },
  at: minutes(0)
}
const answer: BotItemEvent = {
  id: 'e2',
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { text: 'Yes, have someone compare them with what was merged.' },
  at: minutes(5)
}
const stopped: BotItemEvent = {
  id: 'e3',
  kind: 'status',
  actor: orca,
  data: { from: 'working', to: 'waiting', note: 'Usage limit reached, resets this evening' },
  at: minutes(6)
}

const list = (events: readonly BotItemEvent[], links: BotItemLinkView[]) => () => (
  <div className="bg-sidebar px-3.5 py-3">
    <BotItemActivityList bot={bot} item={{ ...item, links }} events={events} />
  </div>
)

const workerLast = list([question, answer], [worker(TWO_LINES, 6)])
export const workerTwoLines = defineFixture({ width: 600, render: workerLast })
export const workerNarrow = defineFixture({ width: 320, render: workerLast })
export const workerOneLine = defineFixture({
  width: 600,
  render: list([question, answer], [worker('Compare the notes', 6)])
})
export const workerOnly = defineFixture({ width: 600, render: list([], [worker(TWO_LINES, 6)]) })
export const orcaEventNarrow = defineFixture({
  width: 320,
  render: list([question, answer, stopped], [])
})
export const commentLast = defineFixture({
  width: 600,
  render: list([question, answer], [worker(TWO_LINES, 3)])
})

let publish: (event: AgentSessionStatusEvent) => void = () => {}
function reply(running: boolean): void {
  publish({
    type: 'status',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the waiting card reads only these fields.
    session: {
      sessionId: CHAT,
      hostExecutionOwned: true,
      status: running ? 'working' : 'idle',
      ...(running ? { replyItemEvents: [answer.id] } : {})
    } as Extract<AgentSessionStatusEvent, { type: 'status' }>['session']
  })
}

function stubStatusFeed(): void {
  const runtime = window.api.runtime
  const subscribe = runtime.subscribe.bind(runtime)
  runtime.subscribe = async (request, onResponse) => {
    if (request.method !== 'agentSession.subscribeStatus') {
      return subscribe(request, onResponse)
    }
    publish = (event) =>
      onResponse({ id: 'fixture', ok: true, result: event, _meta: { runtimeId: 'fixture' } })
    setTimeout(() => {
      publish({ type: 'snapshot', sessions: [] })
      reply(true)
    })
    return { unsubscribe: () => {}, sendBinary: () => {} }
  }
}

/** The owner answers in this view; the reply starts a worker. */
function Answered(): React.JSX.Element {
  const [answered, setAnswered] = useState(false)
  useEffect(() => setAnswered(true), [])
  return (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList
        bot={bot}
        item={{
          ...item,
          links: answered ? [worker(TWO_LINES, 6)] : [],
          commentMail: { eventId: answer.id, sessionId: CHAT, read: true }
        }}
        events={answered ? [question, answer] : [question]}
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

const responding = (frame: HTMLElement) => untilShown(frame, '[role=status] [aria-hidden=false]')
export const replyRunning = defineFixture({
  width: 600,
  setup: stubStatusFeed,
  render: () => <Answered />,
  interact: responding
})
export const replyEnded = defineFixture({
  width: 600,
  setup: stubStatusFeed,
  render: () => <Answered />,
  interact: async (frame) => {
    await responding(frame)
    reply(false)
    await untilShown(frame, '[role=status] [aria-hidden=true]:has([data-item-activity-card])')
  }
})

const LONG_QUESTION =
  'Should the garden guide open with the watering table, or with the planting calendar that most readers asked for during the last two weeks of spring feedback?'

let showAsk: () => void = () => {}

/** The reply that opened out of the waiting card asked a long question, since answered. */
function AnsweredAsk({ prompt }: { prompt: string }): React.JSX.Element {
  const [asked, setAsked] = useState(false)
  useEffect(() => {
    showAsk = () => setAsked(true)
  }, [])
  const ask: BotItemEvent = {
    id: 'e4',
    kind: 'commented',
    actor: by,
    data: { text: prompt, ask: { questions: [{ prompt, options: [{ label: 'The table' }] }] } },
    at: minutes(7)
  }
  const picked: BotItemEvent = {
    id: 'e5',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'The table', answers: ask.id },
    at: minutes(8)
  }
  return (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList
        bot={bot}
        item={{ ...item, commentMail: { eventId: answer.id, sessionId: CHAT, read: true } }}
        events={asked ? [question, answer, ask, picked] : [question, answer]}
      />
    </div>
  )
}

const answeredAsk = (width: number, prompt: string) =>
  defineFixture({
    width,
    setup: stubStatusFeed,
    render: () => <AnsweredAsk prompt={prompt} />,
    interact: async (frame) => {
      await responding(frame)
      showAsk()
      await untilShown(frame, 'button[aria-expanded=false]')
    }
  })
export const answeredAskNarrow = answeredAsk(340, LONG_QUESTION)
export const answeredAskWide = answeredAsk(700, LONG_QUESTION)
export const answeredAskLongWord = answeredAsk(340, 'watering_table_'.repeat(14))
