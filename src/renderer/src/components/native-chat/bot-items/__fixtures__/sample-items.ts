// The items the sample chats are about, as their bot's Items tab reads them.
import type { BotItem } from '#shared/bots/items/bot-items'
import { SAMPLE_BOT, SAMPLE_START } from './sample-cast'

export type SampleItems = {
  items: () => readonly BotItem[]
  add: (number: number, title: string, fields?: Partial<BotItem>) => void
}

export function createSampleItems(): SampleItems {
  const items: BotItem[] = []
  const owner = { botId: SAMPLE_BOT.id, name: SAMPLE_BOT.name }
  return {
    items: () => items,
    add: (number, title, fields) =>
      items.push({
        uid: `sample-item-${number}`,
        number,
        owner,
        title,
        description: null,
        doneMeans: null,
        status: 'planned',
        chat: { id: SAMPLE_BOT.chatId, kind: 'home', title: null },
        madeBy: { ...owner, chatId: SAMPLE_BOT.chatId },
        question: null,
        closeNote: null,
        wait: null,
        links: [],
        version: 0,
        lastEventId: 'e0',
        othersLastEventId: 'e0',
        snoozedUntil: null,
        lastActivityAt: SAMPLE_START,
        createdAt: SAMPLE_START,
        updatedAt: SAMPLE_START,
        closedAt: null,
        ...fields
      })
  }
}
