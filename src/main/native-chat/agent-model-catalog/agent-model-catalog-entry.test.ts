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

it('keeps a signed-in listing through signed-out probes and recovers on sign-in', () => {
  const identity = { agent: 'claude', fingerprint: 'claude' }
  const model = (id: string) => ({ id, label: id, isDefault: false, efforts: [] })
  const probe = (ids: string[], extra: object = {}) => ({
    origin: 'probe' as const,
    models: ids.map(model),
    complete: true,
    ...extra
  })
  const signedOutProbe = probe(['claude-sonnet'], {
    unavailable: { reason: 'notSignedIn', account: 'system' }
  })
  const signedIn = agentModelCatalogEntryWithSuccess(
    undefined,
    identity,
    probe(['claude-sonnet', 'gateway-model'], { configured: { model: 'gateway-model' } }),
    'discovery',
    1
  )!
  const signedOut = agentModelCatalogEntryWithSuccess(
    signedIn,
    identity,
    signedOutProbe,
    'discovery',
    2
  )!
  const stillSignedOut = agentModelCatalogEntryWithSuccess(
    signedOut,
    identity,
    signedOutProbe,
    'discovery',
    3
  )!

  expect(stillSignedOut.models.map((row) => row.id)).toEqual(['claude-sonnet', 'gateway-model'])
  expect(stillSignedOut.unavailable).toBe(true)
  expect(stillSignedOut.configured?.modelId).toBe('gateway-model')

  const recovered = agentModelCatalogEntryWithSuccess(
    stillSignedOut,
    identity,
    probe(['claude-sonnet', 'gateway-model', 'new-model']),
    'discovery',
    4
  )!
  expect(recovered.models.map((row) => row.id)).toEqual([
    'claude-sonnet',
    'gateway-model',
    'new-model'
  ])
  expect(recovered.unavailable).toBeUndefined()

  const firstSignedOut = agentModelCatalogEntryWithSuccess(
    undefined,
    identity,
    signedOutProbe,
    'discovery',
    1
  )!
  expect(firstSignedOut.models.map((row) => row.id)).toEqual(['claude-sonnet'])
})

it('adds new models from a signed-out probe without dropping kept models or stealing default, and lets a signed-in probe shrink the list', () => {
  const identity = { agent: 'claude', fingerprint: 'claude' }
  const model = (id: string, isDefault = false) => ({ id, label: id, isDefault, efforts: [] })
  const signedIn = agentModelCatalogEntryWithSuccess(
    undefined,
    identity,
    {
      origin: 'probe',
      complete: true,
      models: [model('claude-opus-5-5'), model('gateway-model')],
      configured: { model: 'gateway-model' }
    },
    'discovery',
    1
  )!

  const signedOutWithNew = agentModelCatalogEntryWithSuccess(
    signedIn,
    identity,
    {
      origin: 'probe',
      complete: true,
      models: [
        model('claude-opus-5-5'),
        model('claude-opus-5-6', true),
        model('claude-sonnet-5-6')
      ],
      unavailable: { reason: 'notSignedIn', account: 'system' }
    },
    'discovery',
    2
  )!

  expect(signedOutWithNew.models.map((row) => `${row.id}${row.isDefault ? '*' : ''}`)).toEqual([
    'claude-opus-5-5',
    'gateway-model*',
    'claude-opus-5-6',
    'claude-sonnet-5-6'
  ])
  expect(signedOutWithNew.unavailable).toBe(true)
  expect(signedOutWithNew.configured?.modelId).toBe('gateway-model')

  const shorterSignedIn = agentModelCatalogEntryWithSuccess(
    signedOutWithNew,
    identity,
    {
      origin: 'probe',
      complete: true,
      models: [model('claude-opus-5-6')],
      configured: { model: 'claude-opus-5-6' }
    },
    'discovery',
    3
  )!

  expect(shorterSignedIn.models.map((row) => `${row.id}${row.isDefault ? '*' : ''}`)).toEqual([
    'claude-opus-5-6*'
  ])
  expect(shorterSignedIn.unavailable).toBeUndefined()
  expect(shorterSignedIn.configured?.modelId).toBe('claude-opus-5-6')
})
