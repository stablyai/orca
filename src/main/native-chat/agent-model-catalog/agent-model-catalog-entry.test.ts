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
