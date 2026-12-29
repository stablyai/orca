import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { ComposioBots } from '../../../../../composio/composio-bots'
import { ComposioCleanup } from '../../../../../composio/composio-cleanup'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import * as composio from '../composio/bots-composio'
import { botShareCreateDeps } from '../sharing/share-create-deps'
import * as tools from '../tools/bots-tools'

it('signs a failed install’s tools out before removing the bot, even when the Composio key is unreadable', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const folder = mkdtempSync(join(tmpdir(), 'orca-discard-installed-'))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  const runtime = new OrcaRuntimeService(null)
  const bot = makeTestBot({ id: 'bot-1', name: 'Reviewer' })
  const steps: string[] = []
  const cleanup = new ComposioCleanup(join(folder, 'pending.json'))
  // Built here: the runtime's own instance would read this computer's saved key.
  const composioBots = new ComposioBots({
    keys: {
      read: () => Promise.reject(new Error('key unreadable')),
      save: () => undefined,
      clear: () => undefined
    },
    cliOf: () => Promise.reject(new Error('no tools')),
    botIds: () => [],
    onChange: () => undefined,
    cleanup
  })
  vi.spyOn(composio, 'composioBotsOf').mockReturnValue(composioBots)
  vi.spyOn(composioBots, 'forget').mockImplementation(async () => void steps.push('composio'))
  vi.spyOn(tools, 'forgetDeletedBotTools').mockImplementation(async () => void steps.push('tools'))
  vi.spyOn(runtime.parts.bots.records, 'discardUnfinished').mockImplementation(
    async (_id, _pending, before) => {
      await before?.(bot)
      steps.push('removed')
      return { deleted: true }
    }
  )

  await botShareCreateDeps(runtime).bots.discardUnfinished('bot-1')

  expect(steps).toEqual(['tools', 'removed', 'composio'])
  expect(await cleanup.pending()).toEqual([{ botId: 'bot-1', project: null }])
})
