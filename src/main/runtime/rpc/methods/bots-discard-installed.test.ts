import { expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/bot.test-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import * as composio from './bots-composio'
import { botShareCreateDeps } from './bots-share-create-deps'
import * as tools from './bots-tools'

it('signs a failed install’s tools out before removing the bot, even when Composio can’t list it', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const runtime = new OrcaRuntimeService(null)
  const bot = makeTestBot({ id: 'bot-1', name: 'Reviewer' })
  const steps: string[] = []
  const composioBots = composio.composioBotsOf(runtime)
  vi.spyOn(composio, 'composioBotsOf').mockReturnValue(composioBots)
  vi.spyOn(composioBots, 'willDelete').mockRejectedValue(new Error('key unreadable'))
  vi.spyOn(composioBots, 'forget').mockImplementation(async () => void steps.push('composio'))
  vi.spyOn(tools, 'forgetDeletedBotTools').mockImplementation(async () => void steps.push('tools'))
  vi.spyOn(runtime.bots, 'discardUnfinished').mockImplementation(async (_id, _pending, before) => {
    await before?.(bot)
    steps.push('removed')
    return { deleted: true }
  })

  await botShareCreateDeps(runtime).bots.discardUnfinished('bot-1')

  expect(steps).toEqual(['tools', 'removed', 'composio'])
})
