// Sample data: Larkspur Cycles, an invented bike shop, and its invented agents. Nothing here is a real
// business, person, address or account, and the clock is fixed so every run draws the same chat.
import type { BotItem } from '#shared/bots/items/bot-items'
import { SAMPLE_START } from './sample-cast'
import { frontDeskChat } from './front-desk-chat'
import { errandsChat, openDayChat } from './open-day-chat'
import { rideWeekChat } from './ride-week-chat'
import { createSampleItems } from './sample-items'
import type { SampleBotJournal } from './sample-journal'

export type SampleBotChat = Pick<SampleBotJournal, 'items' | 'submissions'> & {
  sessionId: string
}

export type SampleChatName = 'rideWeek' | 'openDay' | 'errands' | 'frontDesk'

export type SampleBikeShop = {
  now: number
  chats: Readonly<Record<SampleChatName, SampleBotChat>>
  items: readonly BotItem[]
}

export function createSampleBikeShop(): SampleBikeShop {
  const items = createSampleItems()
  const now = SAMPLE_START + 254 * 60_000
  const chats = {
    rideWeek: rideWeekChat(items, SAMPLE_START + 90 * 60_000),
    openDay: openDayChat(items, SAMPLE_START + 110 * 60_000, now),
    errands: errandsChat(items, SAMPLE_START + 120 * 60_000),
    frontDesk: frontDeskChat(items, SAMPLE_START + 130 * 60_000)
  }
  return { now, chats, items: items.items() }
}
