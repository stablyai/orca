import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BotPanelFrame } from '../../../component-fixtures/BotPanelFrame'
import {
  botPanelPage,
  fixtureChat,
  fixtureCos,
  stubBotPanel
} from '../../../component-fixtures/fixture-bot-panel'
import type { BotActivity } from '#shared/bots/work/bot-activity-model'
import { botChatFoldKey } from '#shared/bots/chat-tree/bot-chat-tree'

const now = Date.now()
const bot = { ...fixtureCos, name: 'Bot builder' }
const CHATS = [
  fixtureChat('home', 'Home Chat', { origin: 'home', tab: true, lastActiveAt: now - 60_000 }),
  fixtureChat('draft', 'Draft the release notes', { lastActiveAt: now - 3_600_000 }),
  fixtureChat('layout', 'Feedback on HTML layout', { lastActiveAt: now - 86_400_000 }),
  fixtureChat('review', 'Review the dictation retry', { lastActiveAt: now - 2 * 86_400_000 })
]
const ACTIVITY: BotActivity = {
  workers: [],
  inProgress: [],
  completed: [],
  automations: [],
  waits: [],
  upNext: { state: { running: false, seenAt: 1 }, items: [] }
}
const store = { ...botPanelPage(true, null), rightSidebarTab: 'bot-chats' as const }

// Archived at its last activity, as Archive chat stores it.
const setup = (): void => {
  stubBotPanel(ACTIVITY, bot, CHATS)()
  const layout = CHATS[2]
  window.localStorage.setItem(
    'orca.bot-chat-archive.v1',
    JSON.stringify({ [botChatFoldKey(bot.hostId, bot.id, layout.chatId)]: layout.lastActiveAt })
  )
}

const pick = async (frame: HTMLElement, label: string): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 300))
  const item = [...frame.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (entry) => entry.textContent?.trim() === label
  )
  item?.click()
  await new Promise((resolve) => setTimeout(resolve, 300))
}

/** Active leaves the archived chat out. */
export const activeWithArchived = defineFixture({
  width: 350,
  store,
  setup,
  render: () => <BotPanelFrame />
})

/** Archived lists only the archived chat; its menu offers Restore chat. */
export const archivedList = defineFixture({
  width: 350,
  store,
  setup,
  render: () => <BotPanelFrame />,
  interact: (frame) => pick(frame, 'Archived')
})
