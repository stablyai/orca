// Guards PRs #88807 and #90307: the chat and its running turn are read from the database on the main thread, so every worker start
// and every question would pay for it long after the owner was told.
import { afterEach, expect, it, vi } from 'vitest'
import type { BotWorkIntro } from '#shared/bots/settings/bot-work-intro'
import { makeTestBot } from '../../../../bots/core/bot.test-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { BotItemWriter } from './items/items-caller'
import { prepareBotWorkIntroTip } from './work-intro'

afterEach(() => vi.restoreAllMocks())

async function chatAndTurnReads(botWorkIntro: BotWorkIntro): Promise<[number, number]> {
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
  const findWriter = vi.fn(() => writer)
  await prepareBotWorkIntroTip(runtime, findWriter, 'codeWork')
  await prepareBotWorkIntroTip(runtime, findWriter, 'questions')
  return [findWriter.mock.calls.length, reads.mock.calls.length]
}

it('looks up the chat and its running turn only for a sentence still owed', async () => {
  expect(await chatAndTurnReads([])).toEqual([2, 2])
  expect(await chatAndTurnReads(['codeWork'])).toEqual([1, 1])
  expect(await chatAndTurnReads(['codeWork', 'questions'])).toEqual([0, 0])
  expect(await chatAndTurnReads('card')).toEqual([0, 0])
})
