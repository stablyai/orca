import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import type { SampleChatName } from './__fixtures__/sample-bike-shop'
import {
  SAMPLE_CHAT_STORE,
  SampleBotChatFrame,
  setupSampleChat
} from './__fixtures__/sample-bot-chat-frame'
import { pressInSampleChat, scrollSampleChatTo } from './__fixtures__/sample-bot-chat-scroll'

/** A chat with `row` (the first words of one row) `above` px below the top, or at its end without one. */
const scene = (
  chat: SampleChatName,
  row: string | undefined,
  {
    width = 820,
    height = 860,
    workers = 2,
    above = 90,
    cards = true,
    press = []
  }: {
    width?: number
    height?: number
    workers?: number
    above?: number
    cards?: boolean
    press?: readonly string[]
  } = {}
) =>
  defineFixture({
    width,
    store: SAMPLE_CHAT_STORE,
    setup: () => {
      setupSampleChat()
      useAppStore.setState(({ settings }) => ({
        settings: settings && { ...settings, nativeChatBotItemCards: cards }
      }))
    },
    render: () => <SampleBotChatFrame chat={chat} height={height} workers={workers} />,
    interact: async (frame) => {
      await scrollSampleChatTo(frame, row, above)
      for (const selector of press) {
        await pressInSampleChat(frame, selector)
      }
    }
  })

const NEXT = '[data-native-chat-item-step="1"]'
const LIST = '[data-native-chat-item-place]'
const OTHER_CHAT = '[data-native-chat-item-chat="folded"] [role=menuitem]'
const CLOSED = '[data-native-chat-item-group="closed"] [role=menuitem]'
const ROW = {
  start: 'We’re doing',
  longReply: 'It stays on quiet roads',
  table: 'Let’s also have',
  noItem: 'How many people',
  helmets: 'Children’s helmets',
  poster: 'Make one poster',
  relayed: 'I closed the workshop chat',
  threeItems: 'Three things for the club ride'
}

export const cards = scene('openDay', ROW.table)
export const cardsOff = scene('openDay', ROW.table, { cards: false })
export const cardsNarrow = scene('openDay', ROW.table, { width: 420 })
export const cardsNarrowest = scene('openDay', ROW.table, { width: 330 })
export const cardsWide = scene('openDay', ROW.table, { width: 1440 })
export const cardsVeryWide = scene('openDay', ROW.table, { width: 1900 })
export const severalItems = scene('rideWeek', ROW.threeItems, { above: 260 })

export const heldHeader = scene('openDay', ROW.longReply)
export const heldHeaderOff = scene('openDay', ROW.longReply, { cards: false })
export const heldHeaderNarrow = scene('openDay', ROW.longReply, { width: 420 })

export const relayedMail = scene('frontDesk', ROW.relayed, { height: 1500, workers: 0 })
export const relayedMailOff = scene('frontDesk', ROW.relayed, {
  height: 1500,
  workers: 0,
  cards: false
})
export const relayedMailMenu = scene('frontDesk', undefined, {
  workers: 0,
  press: ['[data-bot-reply-source-more]']
})

export const listOpen = scene('openDay', ROW.table, { press: [LIST] })
export const listOtherChat = scene('openDay', ROW.table, { press: [LIST, OTHER_CHAT] })
export const listNarrow = scene('openDay', ROW.table, { width: 420, press: [LIST] })
export const listLong = scene('errands', 'Insurance papers', { press: [LIST] })
export const listNoItem = scene('openDay', ROW.noItem, { above: 260, press: [LIST] })
export const listClosedOpened = scene('openDay', ROW.table, { press: [LIST, CLOSED] })
export const placeClosed = scene('openDay', ROW.helmets, { above: 200 })
export const listAtClosed = scene('openDay', ROW.helmets, { above: 200, press: [LIST] })
export const placeSeveral = scene('openDay', ROW.poster, { above: 200 })
export const placeLast = scene('openDay', undefined)
export const stepNext = scene('openDay', ROW.start, { press: [NEXT] })
export const stepPastClosed = scene('openDay', ROW.table, { press: [NEXT] })
