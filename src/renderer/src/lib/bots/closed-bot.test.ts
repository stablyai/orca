// What a window says of a bot that got a new owner: why it doesn't open yet, and who typed there before.
import { beforeEach, expect, it, vi } from 'vitest'
import { openBotFromSidebar } from '@/components/bots/sidebar/rows/BotRow'
import { openBotHome, openBotHomeTab, openBotWorkspace } from '@/lib/bot-home-open'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { pastOwnerTypist } from './past-owner-typist'

const said = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: Object.assign(said, { error: said, success: said }) }))

const bot = makeTestBot({ id: 'scout', name: 'Scout', belongsTo: 'Maya Lind' })

beforeEach(() => said.mockClear())

// Each place that opens a bot would close without a word, and the person clicks again and again.
it.each([
  ['its home', () => openBotHome(bot)],
  ['its home tab', () => openBotHomeTab(bot)],
  ['its workspace', () => openBotWorkspace(bot)],
  ['its row', () => openBotFromSidebar(bot, () => {})]
])('says once why a bot that waits for its new owner doesn’t open: %s', async (_what, open) => {
  await open()
  expect(said).toHaveBeenCalledTimes(1)
  expect(said).toHaveBeenCalledWith('Scout', {
    id: 'closed-bot:scout',
    description: 'Belongs to Maya Lind'
  })
})

// Read from another computer, "This computer" would name the wrong one.
it('names the computer that the old owner typed at', () => {
  const maya = { accountId: 'maya', name: 'Maya Lind', until: 10 }
  const typed = { typedAtHost: true, timestamp: 5 } as const
  const from = (computer: string | undefined, past: object = {}) =>
    pastOwnerTypist({ pastOwners: [{ ...maya, ...past }] }, typed, computer)?.computer
  expect(from('Office Mac')).toBe('Office Mac')
  // It moved since, so it isn't the one the bot lives on.
  expect(from('Lea’s MacBook', { computer: 'Office Mac' })).toBe('Office Mac')
  expect(
    pastOwnerTypist({ pastOwners: [maya] }, { ...typed, timestamp: 11 }, 'Office Mac')
  ).toBeUndefined()
})
