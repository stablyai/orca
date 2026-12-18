import { describe, expect, it } from 'vitest'
import {
  agentModelCatalogEntryWithSuccess,
  entryWithConfiguredDefault
} from './agent-model-catalog-entry'
import { AgentModelCatalogInternPool } from './agent-model-catalog-intern'
import { parseCatalogEntry } from './agent-model-catalog-row-codec'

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

describe('qoder-cn display-name probe and live ACP key merging', () => {
  const identity = { agent: 'qoder-cn', fingerprint: 'qoder-cn-fp' }
  const probeModels = [
    { id: 'Auto', label: 'Auto', isDefault: true, efforts: [], effortsKnown: false as const },
    {
      id: 'DeepSeek-Flash',
      label: 'DeepSeek-Flash',
      isDefault: false,
      efforts: [],
      effortsKnown: false as const
    },
    {
      id: 'ProbeOnly',
      label: 'ProbeOnly',
      isDefault: false,
      efforts: [],
      effortsKnown: false as const
    }
  ]
  const efforts = [
    { value: 'low', label: 'Low' },
    { value: 'high', label: 'High' }
  ]
  const liveModels = [
    { id: 'auto', label: 'Auto (default)', isDefault: false, efforts: [] },
    {
      id: 'dfmodel',
      label: 'DeepSeek-Flash',
      isDefault: false,
      efforts,
      defaultEffort: 'high'
    }
  ]

  it('folds bare probe display names onto live ACP keys when probe is newer, keeping probe-only rows', () => {
    const live = agentModelCatalogEntryWithSuccess(
      undefined,
      identity,
      { origin: 'live-session', models: liveModels },
      'live',
      10
    )!
    const merged = agentModelCatalogEntryWithSuccess(
      live,
      identity,
      {
        origin: 'probe',
        models: probeModels,
        configured: { model: 'DeepSeek-Flash', effort: 'high' }
      },
      'discovery',
      20
    )!

    expect(merged.models.map((m) => m.id)).toEqual(['auto', 'dfmodel', 'ProbeOnly'])
    expect(merged.models[0]).toEqual({
      id: 'auto',
      label: 'Auto (default)',
      isDefault: false,
      efforts: []
    })
    expect(merged.models[1]).toEqual({
      id: 'dfmodel',
      label: 'DeepSeek-Flash',
      isDefault: true,
      efforts,
      defaultEffort: 'high',
      declaredDefaultEffort: null
    })
    expect(merged.models[2]).toEqual({
      id: 'ProbeOnly',
      label: 'ProbeOnly',
      isDefault: false,
      efforts: [],
      effortsKnown: false
    })
  })

  it('keeps probe isDefault when live is newer and on persisted row hydration', () => {
    const probed = agentModelCatalogEntryWithSuccess(
      undefined,
      identity,
      { origin: 'probe', models: probeModels },
      'discovery',
      10
    )!
    const merged = agentModelCatalogEntryWithSuccess(
      probed,
      identity,
      { origin: 'live-session', models: liveModels },
      'live',
      20
    )!

    expect(merged.models.map((m) => ({ id: m.id, isDefault: m.isDefault }))).toEqual([
      { id: 'auto', isDefault: true },
      { id: 'dfmodel', isDefault: false }
    ])
    expect(merged.models[1]?.efforts).toEqual(efforts)

    const hydrated = parseCatalogEntry(
      {
        agent: 'qoder-cn',
        fingerprint: 'qoder-cn-fp',
        discovered: { origin: 'probe', at: 30, models: probeModels },
        live: { origin: 'live-session', at: 20, models: liveModels }
      },
      new AgentModelCatalogInternPool()
    )!
    expect(hydrated.models.map((m) => ({ id: m.id, isDefault: m.isDefault }))).toEqual([
      { id: 'auto', isDefault: true },
      { id: 'dfmodel', isDefault: false },
      { id: 'ProbeOnly', isDefault: false }
    ])
    expect(hydrated.models[1]?.efforts).toEqual(efforts)
  })

  it('skips ambiguous labels, explicit non-bare ids, and other agents', () => {
    const ambiguousLive = [
      { id: 'auto', label: 'Auto (default)', isDefault: false, efforts: [] },
      { id: 'auto2', label: 'Auto', isDefault: false, efforts: [] },
      { id: 'dfmodel', label: 'DeepSeek-Flash', isDefault: false, efforts }
    ]
    const probe = [
      { id: 'Auto', label: 'Auto', isDefault: true, efforts: [], effortsKnown: false as const },
      {
        id: 'custom-id',
        label: 'DeepSeek-Flash',
        isDefault: false,
        efforts: [],
        effortsKnown: false as const
      }
    ]
    const live = agentModelCatalogEntryWithSuccess(
      undefined,
      identity,
      { origin: 'live-session', models: ambiguousLive },
      'live',
      1
    )!
    const merged = agentModelCatalogEntryWithSuccess(
      live,
      identity,
      { origin: 'probe', models: probe },
      'discovery',
      2
    )!
    expect(merged.models.map((m) => m.id)).toEqual(['Auto', 'custom-id'])

    // A keyed probe row (`Auto (custom)`) sharing a label with bare `Auto` makes it ambiguous.
    const ambiguousProbe = agentModelCatalogEntryWithSuccess(
      agentModelCatalogEntryWithSuccess(
        undefined,
        identity,
        {
          origin: 'live-session',
          models: [{ id: 'auto', label: 'Auto (default)', isDefault: false, efforts: [] }]
        },
        'live',
        1
      )!,
      identity,
      {
        origin: 'probe',
        models: [
          { id: 'Auto', label: 'Auto', isDefault: true, efforts: [], effortsKnown: false as const },
          {
            id: 'custom',
            label: 'Auto',
            isDefault: false,
            efforts: [],
            effortsKnown: false as const
          }
        ]
      },
      'discovery',
      2
    )!
    expect(ambiguousProbe.models.map((m) => m.id)).toEqual(['Auto', 'custom'])

    // An empty live ACP ID must never overwrite a valid probe display-name row.
    const emptyLiveId = agentModelCatalogEntryWithSuccess(
      agentModelCatalogEntryWithSuccess(
        undefined,
        identity,
        {
          origin: 'live-session',
          models: [{ id: '', label: 'Auto (default)', isDefault: false, efforts: [] }]
        },
        'live',
        1
      )!,
      identity,
      {
        origin: 'probe',
        models: [
          { id: 'Auto', label: 'Auto', isDefault: true, efforts: [], effortsKnown: false as const }
        ]
      },
      'discovery',
      2
    )!
    expect(emptyLiveId.models.map((m) => ({ id: m.id, isDefault: m.isDefault }))).toEqual([
      { id: 'Auto', isDefault: true }
    ])

    const otherLive = agentModelCatalogEntryWithSuccess(
      undefined,
      { agent: 'antigravity', fingerprint: 'agy' },
      { origin: 'live-session', models: liveModels },
      'live',
      1
    )!
    const otherMerged = agentModelCatalogEntryWithSuccess(
      otherLive,
      { agent: 'antigravity', fingerprint: 'agy' },
      { origin: 'probe', models: probeModels },
      'discovery',
      2
    )!
    expect(otherMerged.models.map((m) => m.id)).toEqual(['Auto', 'DeepSeek-Flash', 'ProbeOnly'])
  })
})
