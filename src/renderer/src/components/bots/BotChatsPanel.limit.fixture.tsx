// The Chats tab's open rows with workers stopped on their usage limit, beside ones asking and running.
import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  BotPanelFrame,
  botPanelPage,
  fixtureChat,
  fixtureCos,
  stubBotPanel
} from '../../component-fixtures/fixture-bot-panel'
import type { BotActivity } from '../../../../shared/bots/bot-activity-model'
import type { BotChatTreeWorker } from '../../../../shared/bots/bot-chat-tree'
import { stubUsageLimitFeed } from '../../component-fixtures/fixture-usage-limit-feed'

const now = Date.now()
const min = 60_000
const bot = { ...fixtureCos, name: 'Bot builder' }
const RESET = now + 40 * min
const chat = fixtureChat
const run = (
  key: string,
  title: string,
  branch: string,
  ago: number,
  extra: Partial<BotChatTreeWorker> = {}
): BotChatTreeWorker => ({
  key,
  title,
  branch,
  state: 'running',
  startedAt: now - ago,
  dispatchId: key,
  ...extra
})
// The bot's page with its Chats tab open.
const chatsTab = (chatState: 'working' | null) => ({
  ...botPanelPage(true, chatState),
  rightSidebarTab: 'bot-chats' as const
})
const ACTIVITY: BotActivity = {
  workers: [],
  inProgress: [],
  completed: [],
  automations: [],
  waits: [],
  upNext: { state: { running: false, seenAt: 1 }, items: [] }
}

// One chat with a worker asking, one running and one stopped on its limit; one with only a stopped worker.
const MIXED_CHATS = [
  chat('home', 'Home Chat', { origin: 'home', tab: true, lastActiveAt: now - 4 * min }),
  chat('mixed', 'Ship the relay fix', {
    tab: true,
    running: [
      run('ask', 'Relay auth retry', 'relay-auth-retry', 9 * min, { state: 'needs-you' }),
      run('build', 'Relay reconnect tests', 'relay-reconnect-tests', 6 * min),
      run('limit', 'Relay docs pass', 'relay-docs-pass', 12 * min, { worktreeId: 'wt-relay-docs' })
    ]
  }),
  chat('stopped', 'Tidy the bot templates', {
    tab: true,
    running: [
      run('limit-only', 'Template cleanup', 'template-cleanup', 15 * min, {
        worktreeId: 'wt-template-cleanup'
      })
    ]
  })
]

function limitMixedFixture(width: number) {
  return defineFixture({
    width,
    store: chatsTab('working'),
    setup: () => {
      stubBotPanel(ACTIVITY, bot, MIXED_CHATS)()
      stubUsageLimitFeed([
        { sessionId: 'relay-docs', workspaceId: 'wt-relay-docs', resetsAt: RESET, auto: false },
        {
          sessionId: 'template-cleanup',
          workspaceId: 'wt-template-cleanup',
          resetsAt: RESET,
          auto: false
        }
      ])
    },
    render: () => <BotPanelFrame />
  })
}

/** Open rows' counts with a worker stopped on its limit, beside one asking and one running. */
export const limitMixed = limitMixedFixture(350)
export const limitMixedNarrow = limitMixedFixture(220)
