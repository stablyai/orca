import { beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { BotItemActivityMark } from '../../../../../shared/bots/items/bot-item-activity-marks'
import type { BotItemsRead } from '@/components/bots/items/use-bot-items'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'
import type { ItemEntry } from './activity-inbox-bot-item-reads'

const fake = vi.hoisted(
  (): {
    marks: Record<string, BotItemActivityMark>
    applied: Record<string, BotItemActivityMark | null>[]
    cleared: number[]
    hostTakes: boolean
  } => ({ marks: {}, applied: [], cleared: [], hostTakes: true })
)

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      botItemActivityMarks: fake.marks,
      activityClearedAtByPaneKey: {},
      applyActivityClearedAt: () => {},
      applyBotItemActivityMarks: (patch: Record<string, BotItemActivityMark | null>) =>
        fake.applied.push(patch)
    })
  }
}))
vi.mock('@/lib/bot-items-seen', () => ({
  markBotItemsSeen: () => {},
  readBotItemsSeen: () => 0,
  readBotItemsCleared: () => 0,
  resendBotItemsCleared: () => {},
  markBotItemsCleared: (_bot: unknown, through: number) => fake.cleared.push(through)
}))
vi.mock('@/lib/bot-item-mark-host-sync', () => ({ queueBotItemMarkPrunes: () => true }))
vi.mock('@/components/bots/hosts/bot-host-capability', () => ({
  botHostTakes: () => fake.hostTakes
}))
vi.mock('./use-bot-needs-you-items', () => ({ isBotNeedsYouItemsReadCurrent: () => true }))
vi.mock('./activity-inbox', () => ({ isBotDroppedByLiveHost: () => false }))

const { clearActivityInboxEntries } = await import('./activity-inbox-clear')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the clear reads only the bot's ref and marks field.
const bot = { id: 'b1', hostId: 'local', itemActivityMarks: {} } as Bot

function item(at: number): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the clear reads only these fields.
  return { uid: `i${at}`, othersLastEventId: `e${at}`, lastEventId: `e${at}` } as BotItem
}

const open = Array.from({ length: 600 }, (_, index) => item(index + 1))
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its identity is compared.
const source = { items: open } as unknown as BotItemsRead
const itemsByBot = new Map<string, BotItemsNeedingYou>([
  ['local\u0000b1', { items: open, open, seen: 0, landed: true, current: true, source }]
])
const entry = (picked: BotItem): ItemEntry => ({
  kind: 'item',
  key: `item:local\u0000b1:${picked.uid}`,
  at: 0,
  bot,
  item: picked,
  read: true
})

beforeEach(() => {
  fake.marks = {}
  fake.applied = []
  fake.cleared = []
  fake.hostTakes = true
})

it('clears 600 items of one bot as one clear, with no per-item marks to outgrow the host', () => {
  expect(clearActivityInboxEntries(open.map(entry), itemsByBot)).toBe(600)
  expect(fake.cleared).toEqual([600])
  expect(fake.applied).toEqual([{}])
})

it('keeps per-item marks above an item left out, and on a host without the clear', () => {
  const picked = open.filter((candidate) => candidate.uid !== 'i300').map(entry)
  clearActivityInboxEntries(picked, itemsByBot)
  expect(fake.cleared).toEqual([299])
  expect(Object.keys(fake.applied[0])).toHaveLength(300)
  fake.hostTakes = false
  fake.applied = []
  fake.cleared = []
  clearActivityInboxEntries(open.slice(0, 10).map(entry), itemsByBot)
  expect(fake.cleared).toEqual([])
  expect(Object.keys(fake.applied[0])).toHaveLength(10)
})
