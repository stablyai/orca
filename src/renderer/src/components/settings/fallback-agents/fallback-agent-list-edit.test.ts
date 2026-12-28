import { expect, it } from 'vitest'
import {
  addFallbackEntry,
  addFallbackEntryOnModel,
  addableFallbackAgents,
  fallbackAddNeedsModel,
  fallbackChoiceRepeats,
  fallbackCustomModelRefusal,
  fallbackRowModelChoices,
  moveFallbackEntry,
  pendingWrittenFallbackNames,
  removeFallbackEntry,
  setFallbackEntryEffort,
  setFallbackEntryModel
} from './fallback-agent-list-edit'
import { fallbackModelChoices } from '#shared/bots/fallback/fallback-agent-entries'
import { botFallbackModeUpdate, botOwnFallbackUpdate } from '../bots/bot-fallback-mode-edit'

const codex = { agent: 'codex' } as const
const tooLong = 'm'.repeat(513)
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
  // Kimi lists no models but runs a typed one, so a second Kimi row waits for its model.
  const kimi = [{ agent: 'kimi' as const }]
  expect(addableFallbackAgents(kimi)).toContain('kimi')
  expect(fallbackAddNeedsModel(kimi, 'kimi')).toBe(true)
  expect(addFallbackEntry(kimi, 'kimi')).toEqual(kimi)
  expect(addFallbackEntryOnModel(kimi, 'kimi', ' k2 ')).toEqual([
    { agent: 'kimi' },
    { agent: 'kimi', model: 'k2' }
  ])
  expect(addFallbackEntryOnModel(kimi, 'kimi', ' ')).toEqual(kimi)
  // Claude still has a listed model to add; Gemini runs only the models it lists.
  expect(fallbackAddNeedsModel(twice, 'claude')).toBe(false)
  expect(addFallbackEntryOnModel([gemini], 'gemini', 'unlisted-model')).toEqual([gemini])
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
  // Cursor's Auto offers no effort.
  const cursor = [{ agent: 'cursor' as const, model: 'gpt-5.3-codex', effort: 'high' }]
  expect(setFallbackEntryModel(cursor, 0, 'auto')[0]).toEqual({ agent: 'cursor', model: 'auto' })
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

it('adds host-listed models after the catalog, catalog labels winning, refused ones left out', () => {
  const catalog = fallbackModelChoices('claude')
  const listed = [
    { id: 'opus', label: 'Opus (host)' },
    { id: 'claude-next', label: 'Claude Next' },
    { id: 'claude-next', label: 'Again' },
    { id: tooLong, label: 'Bad' }
  ]
  expect(fallbackRowModelChoices({ agent: 'claude', model: 'saved-one' }, listed)).toEqual([
    ...catalog,
    { id: 'claude-next', label: 'Claude Next' },
    { id: 'saved-one', label: 'saved-one' }
  ])
  expect(catalog.find((model) => model.id === 'opus')?.label).not.toBe('Opus (host)')
  // Gemini's catalog lists every model it runs, so a host-listed extra would be refused.
  expect(
    fallbackRowModelChoices({ agent: 'gemini' }, [{ id: 'gemini-next', label: 'Next' }])
  ).toEqual(fallbackModelChoices('gemini'))
  expect(fallbackRowModelChoices({ agent: 'opencode' }, [{ id: 'a/b', label: 'A B' }])).toEqual([
    { id: 'a/b', label: 'A B' }
  ])
})

it('takes a typed model only where the host would save it', () => {
  const list = [{ agent: 'gemini' as const }, { agent: 'claude' as const, model: 'claude-next' }]
  const geminiModel = fallbackModelChoices('gemini')[0]!.id
  expect(fallbackCustomModelRefusal(list, 0, 'gemini-next')).toBe('unlisted')
  expect(fallbackCustomModelRefusal(list, 0, ` ${geminiModel} `)).toBeNull()
  expect(fallbackCustomModelRefusal(list, 0, '  ')).toBe('empty')
  expect(fallbackCustomModelRefusal(list, 0, tooLong)).toBe('invalid')
  expect(fallbackCustomModelRefusal([{ agent: 'claude' }], 0, 'claude-next')).toBeNull()
  expect(fallbackCustomModelRefusal([{ agent: 'claude' }, ...list], 0, 'claude-next')).toBe(
    'repeat'
  )
  expect(fallbackCustomModelRefusal([{ agent: 'antigravity' }], 0, 'gemini-9-pro-high')).toBeNull()
  expect(fallbackCustomModelRefusal([{ agent: 'pi' }], 0, 'no-provider')).toBe('provider-id')
  expect(fallbackCustomModelRefusal([{ agent: 'pi' }], 0, 'anthropic/claude-next')).toBeNull()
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

it('retires written agent names once the host re-read changed them, so a later removal stays removed', () => {
  const written = { scope: 'local', stale: JSON.stringify(['codex']), names: ['codex', 'gemini'] }
  expect(pendingWrittenFallbackNames(written, 'local', ['codex'])).toBe(written)
  expect(pendingWrittenFallbackNames(written, 'other', ['codex'])).toBeUndefined()
  let kept = pendingWrittenFallbackNames(written, 'local', ['codex', 'gemini'])
  expect(kept).toBeUndefined()
  // Another app removed gemini: the read matches the stale names again.
  kept = pendingWrittenFallbackNames(kept, 'local', ['codex'])
  expect(kept).toBeUndefined()
})
