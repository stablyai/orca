// A worker that failed and was retried: before, the failed attempt's red X stayed beside the retry;
// now only the retry shows. Both read the tree the host builds from the same Dispatches.
import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  BotPanelFrame,
  botPanelPage,
  fixtureChat,
  fixtureCos,
  stubBotPanel
} from '../../component-fixtures/fixture-bot-panel'
import type { BotActivity } from '../../../../shared/bots/bot-activity-model'
import {
  buildBotChatTree,
  type BotChatTreeDispatch,
  type BotChatTreePlaced
} from '../../../../shared/bots/bot-chat-tree-model'
import { retriedFailures } from '../../../../shared/bots/bot-chat-tree-shown'

const now = Date.now()
const min = 60_000
const bot = { ...fixtureCos, name: 'Bot builder' }
const TITLE = 'Fix the relay reconnect'

const attempt = (id: string, patch: Partial<BotChatTreeDispatch>): BotChatTreePlaced => ({
  chatId: 'home',
  dispatch: {
    id,
    chatId: 'home',
    settled: true,
    failed: false,
    at: now,
    worktreeId: null,
    title: TITLE,
    taskId: 'task_relay',
    ...patch
  }
})

const PLACED = [
  attempt('failed-attempt', { failed: true, at: now - 6 * min }),
  attempt('retry', { settled: false, at: now - 4 * min }),
  attempt('other', { title: 'Check the Slack scopes', taskId: 'task_scopes', at: now - 30 * min })
]

const ACTIVITY: BotActivity = {
  workers: [],
  inProgress: [],
  completed: [],
  automations: [],
  waits: [],
  upNext: { state: { running: false, seenAt: 1 }, items: [] }
}

function homeChat(placed: readonly BotChatTreePlaced[]) {
  const home = fixtureChat('home', 'Home Chat', { origin: 'home', tab: true, lastActiveAt: now })
  const [tree] = buildBotChatTree({ chats: [home], placed, workers: new Map() }).chats
  return { ...home, ...tree }
}

function retriedFixture(placed: readonly BotChatTreePlaced[]) {
  return defineFixture({
    width: 350,
    store: { ...botPanelPage(true, 'working'), rightSidebarTab: 'bot-chats' as const },
    setup: stubBotPanel(ACTIVITY, bot, [homeChat(placed)]),
    render: () => <BotPanelFrame />,
    interact: async (frame) => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      frame.querySelector<HTMLButtonElement>('button[aria-label="Unfold Home Chat"]')?.click()
    }
  })
}

/** As the host built it before: the failed attempt still listed, with its X and failed count. */
export const beforeFix = retriedFixture(PLACED)
const RETIRED = retriedFailures(
  PLACED,
  new Map([
    [
      'task_relay',
      {
        placed: null,
        local: [
          { id: 'failed-attempt', seq: 1 },
          { id: 'retry', seq: 2 }
        ],
        remote: []
      }
    ]
  ])
)
/** The retry alone stands for the work. */
export const afterFix = retriedFixture(PLACED.filter(({ dispatch }) => !RETIRED.has(dispatch.id)))
