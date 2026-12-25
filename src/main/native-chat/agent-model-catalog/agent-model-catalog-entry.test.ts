import { expect, it } from 'vitest'
import {
  agentModelCatalogEntryWithSuccess,
  entryWithConfiguredDefault
} from './agent-model-catalog-entry'

it("takes an ACP listing's configured default over a chat-learned one and keeps the chat's listing", () => {
  const identity = { agent: 'antigravity', fingerprint: 'agy' }
  const models = [
    {
      id: 'gemini-4-carbon',
      label: 'Gemini 4 Carbon',
      isDefault: false,
      efforts: [
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' }
      ]
    }
  ]
  const live = agentModelCatalogEntryWithSuccess(
    undefined,
    identity,
    { origin: 'live-session', models },
    'live',
    1
  )!
  const learned = entryWithConfiguredDefault(
    live,
    { modelId: 'gemini-4-carbon', effort: 'medium' },
    2
  )!

  const listed = agentModelCatalogEntryWithSuccess(
    learned,
    identity,
    { origin: 'probe', models, configured: { model: 'gemini-4-carbon', effort: 'high' } },
    'discovery',
    3
  )

  expect(listed?.configured).toEqual({ modelId: 'gemini-4-carbon', effort: 'high', at: 3 })
  expect(listed?.live).toEqual(learned.live)
})

it('keeps a Droid model menu a chat learned when a later chat switches to another model', () => {
  const identity = { agent: 'droid', fingerprint: 'droid' }
  const stops = [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'XHigh' },
    { value: 'max', label: 'Max' }
  ]
  const listing = (active: string, other: string) => ({
    origin: 'live-session' as const,
    models: [
      { id: active, label: active, isDefault: false, efforts: stops },
      { id: other, label: other, isDefault: false, efforts: [], effortsKnown: false as const }
    ]
  })
  const first = agentModelCatalogEntryWithSuccess(
    undefined,
    identity,
    listing('claude-sonnet-5-6', 'claude-opus-5-6'),
    'live',
    1
  )!
  const switched = agentModelCatalogEntryWithSuccess(
    first,
    identity,
    listing('claude-opus-5-6', 'claude-sonnet-5-6'),
    'live',
    2
  )!

  const sonnet = switched?.models.find((model) => model.id === 'claude-sonnet-5-6')
  const opus = switched?.models.find((model) => model.id === 'claude-opus-5-6')
  expect(new Set(switched?.models.map((model) => model.id))).toEqual(
    new Set(['claude-sonnet-5-6', 'claude-opus-5-6'])
  )
  expect(sonnet?.efforts).toEqual(stops)
  expect(sonnet?.effortsKnown).toBeUndefined()
  expect(opus?.efforts).toEqual(stops)
})

it('clears a configured default when a listing read settings that name no start model', () => {
  const identity = { agent: 'antigravity', fingerprint: 'agy' }
  const models = [
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', isDefault: false, efforts: [] }
  ]
  const settings = agentModelCatalogEntryWithSuccess(
    undefined,
    identity,
    { origin: 'probe', models, configured: { model: 'gemini-4-carbon' } },
    'discovery',
    1
  )!

  const unread = agentModelCatalogEntryWithSuccess(
    settings,
    identity,
    { origin: 'probe', models },
    'discovery',
    2
  )
  const unknown = agentModelCatalogEntryWithSuccess(
    settings,
    identity,
    { origin: 'probe', models, configured: {} },
    'discovery',
    3
  )

  expect(unread?.configured).toEqual(settings.configured)
  expect(unknown?.configured).toBeNull()
})
