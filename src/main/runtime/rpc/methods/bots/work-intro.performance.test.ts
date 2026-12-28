// Guards PR #88807: the running turn is read from the database on the main thread, so every worker start
// and every question would pay for it long after the owner was told.
import { afterEach, expect, it, vi } from 'vitest'
import type { BotWorkIntro } from '#shared/bots/settings/bot-work-intro'
import { makeTestBot } from '../../../../bots/core/bot.test-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { BotItemWriter } from './items/items-caller'
import { prepareBotWorkIntroTip } from './work-intro'

afterEach(() => vi.restoreAllMocks())

async function turnReads(botWorkIntro: BotWorkIntro): Promise<number> {
  const runtime = new OrcaRuntimeService(null)
  const bot = makeTestBot({ id: 'bot-1' })
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([bot])
  vi.spyOn(runtime.parts.bots.records, 'workChoices').mockReturnValue({
    codeWork: 'workers',
    questions: 'needs-you'
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a store with only the settings the intro reads.
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
    getSettings: () => ({ botWorkIntro })
  } as unknown as ReturnType<typeof runtime.parts.host.requireStore>)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // The read needs the database first, so the count stops there.
  const reads = vi
    .spyOn(runtime.parts.orchestration, 'getOrchestrationDb')
    .mockImplementation(() => {
      throw new Error('no database here')
    })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a writer with only the fields the tip reads.
  const writer = { bot, sessionId: 'chat-1', actor: { chatId: 'chat-1' } } as BotItemWriter
  await prepareBotWorkIntroTip(runtime, writer, 'codeWork')
  await prepareBotWorkIntroTip(runtime, writer, 'questions')
  return reads.mock.calls.length
}

it('reads the running turn only for a sentence still owed', async () => {
  expect(await turnReads([])).toBe(2)
  expect(await turnReads(['codeWork'])).toBe(1)
  expect(await turnReads(['codeWork', 'questions'])).toBe(0)
  expect(await turnReads('card')).toBe(0)
})
