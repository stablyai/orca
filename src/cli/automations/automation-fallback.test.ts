import { expect, it } from 'vitest'
import { editedBotTarget, getBotTargetEditFlags } from './automation-bot-create'

it('preserves the first choice when clearing only the second and clears both together', () => {
  const flags = new Map([
    ['fallback-agent', 'codex'],
    ['second-fallback-agent', 'antigravity'],
    ['second-fallback-model', 'gemini-test']
  ])
  const item = { bot: { botId: 'test', runsIn: 'new' as const, resultsTo: 'none' as const } }
  const bot = editedBotTarget(item, getBotTargetEditFlags(flags))
  expect(bot?.fallbackSetup?.agent).toBe('codex')
  expect(bot?.secondFallbackSetup?.launch?.model).toBe('gemini-test')
  const remove = (flag: string) =>
    editedBotTarget({ bot }, getBotTargetEditFlags(new Map([[flag, 'none']])))
  expect(remove('second-fallback-agent')?.fallbackSetup).toEqual(bot?.fallbackSetup)
  expect(remove('second-fallback-agent')?.secondFallbackSetup).toBeUndefined()
  expect(remove('fallback-agent')?.fallbackSetup).toBeUndefined()
  expect(remove('fallback-agent')?.secondFallbackSetup).toBeUndefined()
  expect(() =>
    editedBotTarget({ bot: { ...item.bot, runsIn: 'chat' } }, getBotTargetEditFlags(flags))
  ).toThrow()
  flags.delete('fallback-agent')
  expect(() => editedBotTarget(item, getBotTargetEditFlags(flags))).toThrow()
  flags.set('second-fallback-model', 'claude-example')
  expect(() => getBotTargetEditFlags(flags)).toThrow()
})
