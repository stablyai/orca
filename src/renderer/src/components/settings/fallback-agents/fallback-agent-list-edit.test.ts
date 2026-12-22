import { expect, it } from 'vitest'
import {
  addFallbackEntry,
  addableFallbackAgents,
  fallbackChoiceRepeats,
  fallbackRowModelChoices,
  moveFallbackEntry,
  removeFallbackEntry,
  setFallbackEntryEffort,
  setFallbackEntryModel
} from './fallback-agent-list-edit'
import { botFallbackModeUpdate, botOwnFallbackUpdate } from '../bots/bot-fallback-mode-edit'

const codex = { agent: 'codex' } as const
const gemini = { agent: 'gemini' } as const
const grok = { agent: 'grok' } as const

it('reorders, adds and removes without repeats or passing five', () => {
  const list = [codex, gemini, grok]
  expect(moveFallbackEntry(list, 2, -1)).toEqual([codex, grok, gemini])
  expect(moveFallbackEntry(list, 0, -1)).toEqual(list)
  expect(moveFallbackEntry(list, 2, 1)).toEqual(list)
  expect(removeFallbackEntry(list, 1)).toEqual([codex, grok])
  const full = addFallbackEntry(addFallbackEntry(list, 'kimi'), 'kiro')
  expect(full).toHaveLength(5)
  expect(addFallbackEntry(full, 'goose')).toEqual(full)
  expect(addableFallbackAgents(full)).toEqual([])
})

it('adds an agent already listed on a model the list does not have yet', () => {
  const once = addFallbackEntry([], 'claude')
  expect(once).toEqual([{ agent: 'claude' }])
  const twice = addFallbackEntry(once, 'claude')
  expect(twice).toEqual([{ agent: 'claude' }, { agent: 'claude', model: 'fable' }])
  expect(addableFallbackAgents(twice)).toContain('claude')
  // Kimi lists no models, so a second Kimi row could only repeat the first.
  expect(addableFallbackAgents([{ agent: 'kimi' }])).not.toContain('kimi')
})

it('picks a row model, keeps an effort it offers, clears one it does not, refuses repeats', () => {
  const list = [
    { agent: 'claude' as const, model: 'opus', effort: 'high' },
    { agent: 'claude' as const, model: 'sonnet' }
  ]
  expect(setFallbackEntryModel(list, 0, 'fable')[0]).toEqual({
    agent: 'claude',
    model: 'fable',
    effort: 'high'
  })
  // Haiku offers no effort.
  expect(setFallbackEntryModel(list, 0, 'haiku')[0]).toEqual({ agent: 'claude', model: 'haiku' })
  expect(setFallbackEntryModel(list, 0, undefined)[0]).toEqual({ agent: 'claude' })
  // Agent, model and effort together make an entry, so only an exact repeat is refused.
  expect(setFallbackEntryModel(list, 0, 'sonnet')[0]).toEqual({
    agent: 'claude',
    model: 'sonnet',
    effort: 'high'
  })
  const plain = [list[1], { agent: 'claude' as const, model: 'opus' }]
  expect(setFallbackEntryModel(plain, 1, 'sonnet')).toEqual(plain)
  expect(setFallbackEntryEffort(list, 1, 'low')[1]).toEqual({
    agent: 'claude',
    model: 'sonnet',
    effort: 'low'
  })
  expect(setFallbackEntryEffort([{ agent: 'claude' }], 0, 'low')).toEqual([{ agent: 'claude' }])
  expect(fallbackRowModelChoices({ agent: 'opencode', model: 'a/b' })).toEqual([
    { id: 'a/b', label: 'a/b' }
  ])
})

it('offers an effort or model that would repeat another row as refused', () => {
  const list = [
    { agent: 'claude' as const, model: 'opus', effort: 'high' },
    { agent: 'claude' as const, model: 'opus' }
  ]
  expect(fallbackChoiceRepeats(list, 1, { effort: 'high' })).toBe(true)
  expect(fallbackChoiceRepeats(list, 1, { effort: 'low' })).toBe(false)
  expect(fallbackChoiceRepeats(list, 0, { effort: undefined })).toBe(true)
  expect(fallbackChoiceRepeats(list, 1, { effort: undefined })).toBe(false)
  expect(fallbackChoiceRepeats(list, 0, { model: 'opus' })).toBe(false)
  expect(fallbackChoiceRepeats(list, 1, { model: 'sonnet' })).toBe(false)
})

it('starts an own list from what the bot follows now, and saves shared and off without one', () => {
  const shared = { sharedFallbackAgents: ['claude', 'gemini'] }
  expect(botFallbackModeUpdate({ agent: 'claude' }, 'own', shared)).toEqual({
    fallbackMode: 'own',
    fallbackAgents: ['gemini']
  })
  const own = {
    agent: 'claude' as const,
    fallbackMode: 'off' as const,
    fallbackAgents: ['kimi' as const]
  }
  expect(botFallbackModeUpdate(own, 'own', shared)?.fallbackAgents).toEqual(['kimi'])
  expect(botFallbackModeUpdate(own, 'shared', shared)).toEqual({ fallbackMode: 'shared' })
  expect(botFallbackModeUpdate(own, 'off', shared)).toEqual({ fallbackMode: 'off' })
  expect(botFallbackModeUpdate({ agent: 'claude' }, 'own', null)).toBeNull()
})

it('sends models in fallbackEntries beside the agent names an older host reads', () => {
  expect(botOwnFallbackUpdate([codex, gemini])).toEqual({
    fallbackMode: 'own',
    fallbackAgents: ['codex', 'gemini']
  })
  expect(
    botOwnFallbackUpdate([{ agent: 'claude', model: 'opus', effort: 'high' }, { agent: 'claude' }])
  ).toEqual({
    fallbackMode: 'own',
    fallbackAgents: ['claude'],
    fallbackEntries: [{ agent: 'claude', model: 'opus', effort: 'high' }, { agent: 'claude' }]
  })
})
