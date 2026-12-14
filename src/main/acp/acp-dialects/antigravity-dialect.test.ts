import { expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { ANTIGRAVITY_ACP_DIALECT, antigravityListedFamilySelection } from './antigravity-dialect'
import { acpConcreteModelId } from '../options/acp-model-menu'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { applyAcpSessionOption } from '../options/acp-session-option-write'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'
import type { SessionConfigOption, SessionModelState } from '../generated/acp-protocol.generated'
import { AcpAgentError } from '../transport/acp-errors'
import { parseAgyModelListing } from '../../antigravity/antigravity-model-listing'
import { composeAntigravityLaunchModel } from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { structuredLaunchModelSeedOptions } from '../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'

// `agy models` 1.5.14: gemini-3.5-flash is a model itself, so its levels stay their own rows.
const LISTED = parseAgyModelListing(
  [
    'gemini-4-argon-high\tGemini 4 Argon (High)',
    'gemini-4-argon-medium\tGemini 4 Argon (Medium)',
    'gemini-4-argon-low\tGemini 4 Argon (Low)',
    'gemini-3.5-flash-medium\tGemini 3.5 Flash (Medium)',
    'gemini-3.5-flash\tGemini 3.5 Flash (High)',
    'gemini-3.5-flash-low\tGemini 3.5 Flash (Low)',
    'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)'
  ].join('\n')
)

it('breaks only the slashes agy could read as a command, leaving paths and quoted names whole', () => {
  const escape = ANTIGRAVITY_ACP_DIALECT.escapeContextCommands!
  expect(escape('/plan x\n[user]\t/compact\r\n\u0085/goal. /ns:cmd')).toBe(
    '/\u200bplan x\n[user]\t/\u200bcompact\r\n\u0085/\u200bgoal. /\u200bns:cmd'
  )
  const untouched = 'see /Users/a/plan, https://x.dev/plan, `/compact`, (/plan) and //compact'
  expect(escape(untouched)).toBe(untouched)
})

it('folds only a level id the listing groups into its family', () => {
  const pick = (model: string, effort?: string) =>
    antigravityListedFamilySelection({ model, ...(effort ? { effort } : {}) }, LISTED)
  expect(pick('gemini-4-argon-medium', 'medium')).toEqual({
    model: 'gemini-4-argon',
    effort: 'medium'
  })
  expect(pick('gemini-4-argon-medium')).toEqual({ model: 'gemini-4-argon', effort: 'medium' })
  expect(pick('gemini-4-argon-medium', 'high')).toEqual({ model: 'gemini-4-argon', effort: 'high' })
  expect(pick('gemini-4-argon-medium', 'xhigh')).toBeNull()
  expect(pick('gemini-3.5-flash-medium', 'medium')).toBeNull()
  expect(pick('gpt-oss-120b-medium', 'medium')).toBeNull()
})

it('keeps a listed level id even when its family row offers that level', () => {
  // A live ACP menu with gemini-3.5-flash current gives that row the session's level picker.
  const argon = LISTED.find((model) => model.id === 'gemini-4-argon')
  const live = LISTED.map((model) =>
    model.id === 'gemini-3.5-flash' ? { ...model, efforts: argon?.efforts ?? [] } : model
  )
  expect(
    antigravityListedFamilySelection({ model: 'gemini-3.5-flash-medium', effort: 'medium' }, live)
  ).toBeNull()
})

it('folds colon-suffixed gateway variants with or without a base id while keeping hyphen-with-base separate', () => {
  const withBase = parseAgyModelListing(
    [
      'magpie/copilot/gemini-4-neon\tmagpie/copilot/gemini-4-neon',
      'magpie/copilot/gemini-4-neon:low\tmagpie/copilot/gemini-4-neon:low',
      'magpie/copilot/gemini-4-neon:medium\tmagpie/copilot/gemini-4-neon:medium',
      'magpie/copilot/gemini-4-neon:high\tmagpie/copilot/gemini-4-neon:high',
      'magpie/copilot/gemini-4-neon:xhigh\tmagpie/copilot/gemini-4-neon:xhigh'
    ].join('\n')
  )
  expect(withBase.map((model) => ({ id: model.id, label: model.label }))).toEqual([
    { id: 'magpie/copilot/gemini-4-neon', label: 'magpie/copilot/gemini-4-neon' }
  ])
  expect(withBase[0]?.levelVariants).toBe(true)
  expect(withBase[0]?.efforts).toEqual([
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Extra high' }
  ])
  expect(
    antigravityListedFamilySelection(
      { model: 'magpie/copilot/gemini-4-neon:high', effort: 'high' },
      withBase
    )
  ).toEqual({ model: 'magpie/copilot/gemini-4-neon', effort: 'high' })

  const withoutBase = parseAgyModelListing(
    [
      'magpie/copilot/claude-opus-4-6:low\tmagpie/copilot/claude-opus-4-6:low',
      'magpie/copilot/claude-opus-4-6:high\tmagpie/copilot/claude-opus-4-6:high'
    ].join('\n')
  )
  expect(withoutBase.map((model) => ({ id: model.id, label: model.label }))).toEqual([
    { id: 'magpie/copilot/claude-opus-4-6', label: 'magpie/copilot/claude-opus-4-6' }
  ])
  expect(withoutBase[0]?.efforts).toEqual([
    { value: 'low', label: 'Low' },
    { value: 'high', label: 'High' }
  ])

  const mixed = parseAgyModelListing(
    [
      'gateway/model\tgateway/model',
      'gateway/model:low\tgateway/model:low',
      'gateway/model:medium\tgateway/model:medium',
      'gateway/model-high\tgateway/model-high',
      'custom/only:high\tcustom/only:high'
    ].join('\n')
  )
  expect(mixed.map((model) => model.id)).toEqual([
    'gateway/model',
    'gateway/model-high',
    'custom/only:high'
  ])
  expect(mixed[0]?.efforts.map((effort) => effort.value)).toEqual(['low', 'medium'])
})

it('preserves colon and hyphen separators in concrete, launch, and seed model resolution', () => {
  const state = {
    currentModelId: 'magpie/copilot/gemini-4-neon',
    availableModels: [
      { modelId: 'magpie/copilot/gemini-4-neon', name: 'magpie/copilot/gemini-4-neon' },
      { modelId: 'magpie/copilot/gemini-4-neon:high', name: 'magpie/copilot/gemini-4-neon:high' },
      { modelId: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' },
      { modelId: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash (High)' },
      { modelId: 'gemini-3.5-flash-low', name: 'Gemini 3.5 Flash (Low)' }
    ]
  }
  expect(
    acpConcreteModelId('magpie/copilot/gemini-4-neon', 'high', state, ANTIGRAVITY_ACP_DIALECT)
  ).toBe('magpie/copilot/gemini-4-neon:high')
  // Another agent's `:<effort>` id beside its base is a different model, not this one's effort.
  expect(acpConcreteModelId('magpie/copilot/gemini-4-neon', 'high', state)).toBe(
    'magpie/copilot/gemini-4-neon'
  )
  expect(acpConcreteModelId('gemini-4-argon', 'high', state)).toBe('gemini-4-argon-high')
  expect(acpConcreteModelId('gemini-3.5-flash', 'low', state)).toBe('gemini-3.5-flash')
  const configOnly: SessionConfigOption[] = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'magpie/copilot/claude-opus-4-6:high',
      options: [
        { value: 'magpie/copilot/claude-opus-4-6:low', name: 'magpie/copilot/claude-opus-4-6:low' },
        {
          value: 'magpie/copilot/claude-opus-4-6:high',
          name: 'magpie/copilot/claude-opus-4-6:high'
        }
      ]
    }
  ]
  expect(
    acpConcreteModelId(
      'magpie/copilot/claude-opus-4-6',
      'high',
      null,
      ANTIGRAVITY_ACP_DIALECT,
      configOnly
    )
  ).toBe('magpie/copilot/claude-opus-4-6:high')
  expect(
    acpConcreteModelId('magpie/copilot/claude-opus-4-6', 'high', null, undefined, configOnly)
  ).toBe('magpie/copilot/claude-opus-4-6')
  // When both models and configOptions coexist, colon config variants resolve while hyphen models keep legacy availableModels.
  const mixedConfig: SessionConfigOption[] = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'gemini-4-argon',
      options: [
        { value: 'gemini-4-argon', name: 'Gemini 4 Argon' },
        { value: 'magpie/copilot/claude-opus-4-6:low', name: 'magpie/copilot/claude-opus-4-6:low' },
        {
          value: 'magpie/copilot/claude-opus-4-6:high',
          name: 'magpie/copilot/claude-opus-4-6:high'
        }
      ]
    }
  ]
  expect(
    acpConcreteModelId('gemini-4-argon', 'high', state, ANTIGRAVITY_ACP_DIALECT, mixedConfig)
  ).toBe('gemini-4-argon-high')
  expect(
    acpConcreteModelId(
      'magpie/copilot/claude-opus-4-6',
      'high',
      state,
      ANTIGRAVITY_ACP_DIALECT,
      mixedConfig
    )
  ).toBe('magpie/copilot/claude-opus-4-6:high')
  expect(composeAntigravityLaunchModel('magpie/copilot/claude-opus-4-6:high', 'low')).toBe(
    'magpie/copilot/claude-opus-4-6:high'
  )
  expect(composeAntigravityLaunchModel('gemini-4-argon-high', 'low')).toBe('gemini-4-argon')
  expect(composeAntigravityLaunchModel('magpie/copilot/gemini-4-neon:high', 'high')).toBe(
    'magpie/copilot/gemini-4-neon:high'
  )
  expect(
    structuredLaunchModelSeedOptions(
      { agentLaunchChoices: { antigravity: { options: { effort: 'low' } } } },
      'antigravity',
      { model: 'magpie/copilot/gemini-4-neon:high' }
    )
  ).toEqual({ model: 'magpie/copilot/gemini-4-neon:high' })
})

it('resolves unambiguous agy grouped selectors and rejects ambiguous or conflicting variants', () => {
  const alias = 'gemini-4-neon-·-copilot'
  const config: SessionConfigOption[] = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: alias,
      options: [
        { value: alias, name: 'Gemini 4 Neon · Copilot' },
        { value: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash' }
      ]
    }
  ]
  const state = {
    currentModelId: 'copilot/gemini-4-neon:low',
    availableModels: [
      { modelId: 'copilot/gemini-4-neon:low', name: 'Gemini 4 Neon · Copilot (Low)' },
      { modelId: 'copilot/gemini-4-neon:high', name: 'Gemini 4 Neon · Copilot (High)' },
      { modelId: 'other/gemini-4-neon:high', name: 'Gemini 4 Neon · Other (High)' },
      { modelId: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash' },
      { modelId: 'gw/gemini-3.5-flash:low', name: 'Gemini 3.5 Flash (Low)' }
    ]
  }
  expect(acpConcreteModelId(alias, 'low', state, ANTIGRAVITY_ACP_DIALECT, config)).toBe(
    'copilot/gemini-4-neon:low'
  )
  expect(acpConcreteModelId(alias, 'high', state, ANTIGRAVITY_ACP_DIALECT, config)).toBe(
    'copilot/gemini-4-neon:high'
  )
  // Concrete model IDs stay intact even when another variant shares their display name.
  expect(
    acpConcreteModelId('gemini-3.5-flash', 'low', state, ANTIGRAVITY_ACP_DIALECT, config)
  ).toBe('gemini-3.5-flash')
  // Concrete colon variant paired with a disagreeing thought_level cannot confirm either level.
  expect(
    acpConcreteModelId('copilot/gemini-4-neon:low', 'high', state, ANTIGRAVITY_ACP_DIALECT, config)
  ).toBeUndefined()
  // Display-name collisions across families or selectors stay unresolved instead of guessing.
  const ambiguous = {
    currentModelId: 'a/gemini-4-neon:low',
    availableModels: [
      { modelId: 'a/gemini-4-neon:low', name: 'Gemini 4 Neon · Copilot (Low)' },
      { modelId: 'b/gemini-4-neon:high', name: 'Gemini 4 Neon · Copilot (High)' }
    ]
  }
  expect(acpConcreteModelId(alias, 'low', ambiguous, ANTIGRAVITY_ACP_DIALECT, config)).toBe(alias)
  const duplicateSelectors: SessionConfigOption[] = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'other-alias',
      options: [
        { value: alias, name: 'Gemini 4 Neon · Copilot' },
        { value: 'other-alias', name: 'Gemini 4 Neon · Copilot' }
      ]
    }
  ]
  expect(
    acpConcreteModelId('other-alias', 'low', state, ANTIGRAVITY_ACP_DIALECT, duplicateSelectors)
  ).toBe('other-alias')
})

const GROUPED_GATEWAY = {
  models: {
    currentModelId: 'copilot/gemini-4-neon:low',
    availableModels: [
      { modelId: 'copilot/gemini-4-neon:low', name: 'Gemini 4 Neon · Copilot (Low)' },
      { modelId: 'copilot/gemini-4-neon:high', name: 'Gemini 4 Neon · Copilot (High)' },
      { modelId: 'copilot/gpt-6.2-sol:low', name: 'GPT-6.2 Sol · Copilot (Low)' },
      { modelId: 'copilot/gpt-6.2-sol:max', name: 'GPT-6.2 Sol · Copilot (Max)' },
      { modelId: 'copilot/gpt-6.1-sol-low', name: 'GPT-6.1 Sol · Copilot (Low)' },
      { modelId: 'copilot/gpt-6.1-sol-high', name: 'GPT-6.1 Sol · Copilot (High)' },
      { modelId: 'a/collision:low', name: 'Colliding · Copilot (Low)' },
      { modelId: 'b/collision:high', name: 'Colliding · Copilot (High)' },
      { modelId: 'copilot/dup:low', name: 'Duplicate · Copilot (Low)' },
      { modelId: 'copilot/dup:high', name: 'Duplicate · Copilot (High)' },
      { modelId: 'copilot/odd:low', name: 'Odd · Copilot (Low)' },
      { modelId: 'copilot/odd:high', name: 'Odd · Copilot (High)' },
      { modelId: 'copilot/odd:ultra', name: 'Odd · Copilot (Ultra)' },
      { modelId: 'copilot/split:low', name: 'Split · Copilot (Low)' },
      { modelId: 'copilot/split:high', name: 'Split · Copilot (High)' },
      { modelId: 'copilot/split:max', name: 'Split Max · Copilot (Max)' },
      { modelId: 'copilot/solo', name: 'Solo · Copilot' },
      { modelId: 'copilot/solo-low', name: 'Solo · Copilot (Low)' },
      { modelId: 'copilot/solo-high', name: 'Solo · Copilot (High)' },
      { modelId: 'copilot/vega:low', name: 'Vega · Copilot (Low)' },
      { modelId: 'copilot/vega:high', name: 'Vega · Copilot (High)' },
      { modelId: 'copilot/vega:extra-high', name: 'Vega · Copilot (Extra High)' }
    ]
  },
  configOptions: [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'gemini-4-neon-·-copilot',
      options: [
        { value: 'gemini-4-neon-·-copilot', name: 'Gemini 4 Neon · Copilot' },
        { value: 'gpt-6.2-sol-·-copilot', name: 'GPT-6.2 Sol · Copilot' },
        { value: 'gpt-6.1-sol-·-copilot', name: 'GPT-6.1 Sol · Copilot' },
        { value: 'colliding-·-copilot', name: 'Colliding · Copilot' },
        { value: 'dup-a', name: 'Duplicate · Copilot' },
        { value: 'dup-b', name: 'Duplicate · Copilot' },
        { value: 'odd-·-copilot', name: 'Odd · Copilot' },
        { value: 'split-·-copilot', name: 'Split · Copilot' },
        { value: 'solo-·-copilot', name: 'Solo · Copilot' },
        { value: 'vega-·-copilot', name: 'Vega · Copilot' }
      ]
    },
    {
      id: 'thought_level',
      name: 'Thinking Level',
      category: 'thought_level',
      type: 'select',
      currentValue: 'low',
      options: [{ value: 'low', name: 'Low' }]
    }
  ]
} satisfies { models: SessionModelState; configOptions: SessionConfigOption[] }

function readGroupedGatewayMenu() {
  const options = new AcpStructuredOptions(ANTIGRAVITY_ACP_DIALECT)
  options.adoptSession(GROUPED_GATEWAY, 'new')
  return options.read().models
}

it('advertises efforts for non-running agy grouped selectors and rejects ambiguous names', () => {
  const models = readGroupedGatewayMenu()
  const efforts = (id: string) => {
    const model = models.find((entry) => entry.id === id)
    return [model?.efforts, model?.effortsKnown]
  }
  // The running selector keeps its live thought_level menu.
  expect(efforts('gemini-4-neon-·-copilot')).toEqual([[{ value: 'low', label: 'Low' }], undefined])
  expect(efforts('gpt-6.2-sol-·-copilot')).toEqual([
    [
      { value: 'low', label: 'Low' },
      { value: 'max', label: 'Max' }
    ],
    undefined
  ])
  expect(efforts('gpt-6.1-sol-·-copilot')).toEqual([
    [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ],
    undefined
  ])
  // A hyphen family whose base id is itself listed under the selector's name.
  expect(efforts('solo-·-copilot')).toEqual([
    [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ],
    undefined
  ])
  // A family variant listed under another name is left out: the selector cannot resolve to it.
  expect(efforts('split-·-copilot')).toEqual([
    [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ],
    undefined
  ])
  // Names shared across families or by two selectors stay unresolved instead of guessing, and so
  // does a group with a non-standard level the family's efforts would leave out.
  for (const id of ['colliding-·-copilot', 'dup-a', 'dup-b', 'odd-·-copilot', 'vega-·-copilot']) {
    expect(efforts(id)).toEqual([[], false])
  }
})

it('resolves every effort advertised for an agy grouped selector to that level of its variants', () => {
  const { models, configOptions } = GROUPED_GATEWAY
  const advertised = readGroupedGatewayMenu().flatMap(({ id, efforts }) =>
    efforts.map(({ value }) => ({ id, effort: value }))
  )
  expect(advertised.length).toBeGreaterThan(1)
  const variantIds = new Set(models.availableModels.map(({ modelId }) => modelId))
  for (const { id, effort } of advertised) {
    const resolved = acpConcreteModelId(id, effort, models, ANTIGRAVITY_ACP_DIALECT, configOptions)
    expect(resolved !== undefined && variantIds.has(resolved), `${id} ${effort}`).toBe(true)
    expect(resolved?.endsWith(`:${effort}`) || resolved?.endsWith(`-${effort}`)).toBe(true)
  }
  // A `:` level may contain `-`, so the rest of its group still resolves.
  expect(
    acpConcreteModelId('vega-·-copilot', 'low', models, ANTIGRAVITY_ACP_DIALECT, configOptions)
  ).toBe('copilot/vega:low')
})

it('keeps a grouped selector whose name another select group shares unresolved in menu and write', () => {
  const group = (id: string, name: string, value: string) => ({
    group: id,
    name,
    options: [{ value, name: 'Shared' }]
  })
  const configOptions: SessionConfigOption[] = [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'gemini-3.5-flash',
      options: [
        group('copilot', 'Copilot', 'shared-a'),
        group('other', 'Other', 'shared-b'),
        group('google', 'Google', 'gemini-3.5-flash')
      ]
    }
  ]
  const models = {
    currentModelId: 'gemini-3.5-flash',
    availableModels: [
      { modelId: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash' },
      { modelId: 'x/shared:low', name: 'Shared (Copilot) (Low)' },
      { modelId: 'x/shared:high', name: 'Shared (Copilot) (High)' }
    ]
  }
  const options = new AcpStructuredOptions(ANTIGRAVITY_ACP_DIALECT)
  options.adoptSession({ models, configOptions }, 'new')
  const row = options.read().models.find((model) => model.id === 'shared-a')
  expect([row?.label, row?.efforts, row?.effortsKnown]).toEqual(['Shared (Copilot)', [], false])
  expect(
    acpConcreteModelId('shared-a', 'low', models, ANTIGRAVITY_ACP_DIALECT, configOptions)
  ).toBe('shared-a')
})

it('collapses flat agy acp colon variants and writes effort through the model config option', async () => {
  const availableModels = [
    { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
    { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
    { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { modelId: 'magpie/copilot/gemini-4-neon', name: 'magpie/copilot/gemini-4-neon' },
    { modelId: 'magpie/copilot/gemini-4-neon:low', name: 'magpie/copilot/gemini-4-neon:low' },
    { modelId: 'magpie/copilot/gemini-4-neon:high', name: 'magpie/copilot/gemini-4-neon:high' },
    { modelId: 'magpie/copilot/gemini-4-neon:xhigh', name: 'magpie/copilot/gemini-4-neon:xhigh' },
    { modelId: 'magpie/copilot/claude-opus-4-6:low', name: 'magpie/copilot/claude-opus-4-6:low' },
    { modelId: 'magpie/copilot/claude-opus-4-6:high', name: 'magpie/copilot/claude-opus-4-6:high' }
  ]
  const rawModelOptions = [
    { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
    ...availableModels
      .filter((entry) => entry.modelId.startsWith('magpie/'))
      .map((entry) => ({ value: entry.modelId, name: entry.name }))
  ]
  const buildConfig = (modelValue: string, effortValue?: string): SessionConfigOption[] => [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: modelValue,
      options: rawModelOptions
    },
    ...(modelValue === 'gemini-4-neon'
      ? [
          {
            id: 'thought_level',
            name: 'Thinking Level',
            category: 'thought_level' as const,
            type: 'select' as const,
            currentValue: effortValue ?? 'low',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' }
            ]
          }
        ]
      : [])
  ]

  let currentRawModel = 'magpie/copilot/gemini-4-neon'
  let currentThoughtLevel: string | undefined
  const writes: { configId: string; value: string }[] = []
  const options = new AcpStructuredOptions(ANTIGRAVITY_ACP_DIALECT)
  options.adoptSession(
    {
      models: { currentModelId: currentRawModel, availableModels },
      configOptions: buildConfig(currentRawModel)
    },
    'new'
  )

  const initial = options.read()
  expect(initial.models.map((model) => model.id)).toEqual([
    'gemini-4-neon',
    'magpie/copilot/gemini-4-neon',
    'magpie/copilot/claude-opus-4-6'
  ])
  expect(initial.models[1]?.efforts.map((effort) => effort.value)).toEqual(['low', 'high', 'xhigh'])
  expect(initial.models[2]?.efforts.map((effort) => effort.value)).toEqual(['low', 'high'])
  // Gateway rows are marked, the running one included; agy's own grouped family is not.
  expect(initial.models.map((model) => model.levelVariants)).toEqual([undefined, true, true])
  expect(options.offersEffort('xhigh')).toBe(true)
  expect(options.offersEffort('max')).toBe(false)
  expect(options.refusesEffort('max')).toBe(true)

  const session = {
    spec: { agent: 'antigravity', dialect: ANTIGRAVITY_ACP_DIALECT },
    options,
    connection: {
      setConfigOption: async (configId: string, value: string) => {
        writes.push({ configId, value })
        if (configId === 'model') {
          if (!rawModelOptions.some((choice) => choice.value === value)) {
            throw new Error(`unknown model ${value}`)
          }
          currentRawModel = value
          currentThoughtLevel = value === 'gemini-4-neon' ? 'low' : undefined
        } else if (configId === 'thought_level') {
          currentThoughtLevel = value
        }
        return { configOptions: buildConfig(currentRawModel, currentThoughtLevel) }
      },
      setModel: async () => ({})
    }
  }
  const setOption = (key: string, value: string) =>
    applyAcpSessionOption(session, { key, value }, { agent: 'antigravity', timeoutMs: 5_000 })
  const runMessage = (requested: { model?: string; effort?: string }) =>
    applyAcpMessageOptions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyAcpMessageOptions reads only spec and options here.
      session as unknown as Parameters<typeof applyAcpMessageOptions>[0],
      requested,
      setOption,
      () => true
    )

  // Settings Model = Agent default with Reasoning effort = high applies directly to the active Magpie model.
  await runMessage({ effort: 'high' })
  expect(writes).toEqual([{ configId: 'model', value: 'magpie/copilot/gemini-4-neon:high' }])
  expect(options.read().current).toMatchObject({
    model: 'magpie/copilot/gemini-4-neon',
    effort: 'high',
    confirmed: ['model', 'effort']
  })
  expect(options.concreteModelId()).toBe('magpie/copilot/gemini-4-neon:high')

  // Sending the family row again keeps the running variant instead of resetting to the base id.
  writes.length = 0
  await runMessage({ model: 'magpie/copilot/gemini-4-neon', effort: 'high' })
  expect(writes).toEqual([])

  // Switching to a colon family without an unsuffixed base never writes the nonexistent bare id.
  writes.length = 0
  await runMessage({ model: 'magpie/copilot/claude-opus-4-6', effort: 'high' })
  expect(writes.every((write) => write.value !== 'magpie/copilot/claude-opus-4-6')).toBe(true)
  expect(writes.at(-1)).toEqual({ configId: 'model', value: 'magpie/copilot/claude-opus-4-6:high' })
  expect(options.read().current).toMatchObject({
    model: 'magpie/copilot/claude-opus-4-6',
    effort: 'high'
  })

  // Switching back to a built-in hyphen model uses model + thought_level as before.
  writes.length = 0
  await runMessage({ model: 'gemini-4-neon', effort: 'medium' })
  expect(writes).toEqual([
    { configId: 'model', value: 'gemini-4-neon' },
    { configId: 'thought_level', value: 'medium' }
  ])
  expect(options.concreteModelId()).toBe('gemini-4-neon-medium')

  // Resuming a session already running a colon variant issues no redundant writes.
  writes.length = 0
  const resumedOptions = new AcpStructuredOptions(ANTIGRAVITY_ACP_DIALECT)
  resumedOptions.adoptSession(
    {
      models: { currentModelId: 'magpie/copilot/gemini-4-neon:xhigh', availableModels },
      configOptions: buildConfig('magpie/copilot/gemini-4-neon:xhigh')
    },
    'loaded'
  )
  const resumedSession = { ...session, options: resumedOptions }
  await applyAcpMessageOptions(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyAcpMessageOptions reads only spec and options here.
    resumedSession as unknown as Parameters<typeof applyAcpMessageOptions>[0],
    { model: 'magpie/copilot/gemini-4-neon', effort: 'xhigh' },
    (key, value) =>
      applyAcpSessionOption(
        resumedSession,
        { key, value },
        { agent: 'antigravity', timeoutMs: 5_000 }
      ),
    () => true
  )
  expect(writes).toEqual([])
})

// agy 1.5.25 answers a prompt for a session it no longer holds with only a message, no data.
it('treats a top-level Session not found for this session as session loss', () => {
  const lost = (id: string) => new AcpAgentError(-32002, `Session not found: ${id}`)
  expect(ANTIGRAVITY_ACP_DIALECT.sessionLost?.(lost('agy-1'), 'agy-1')).toBe(true)
  expect(ANTIGRAVITY_ACP_DIALECT.sessionLost?.(lost('agy-2'), 'agy-1')).toBe(false)
})

it('keeps a permission warning from ending on half an emoji at its cap', () => {
  const params = {
    sessionId: 'session-1',
    toolCall: { toolCallId: 'call-1', title: 'Terminal' },
    options: [
      {
        optionId: 'allow_always',
        name: 'Allow Always',
        kind: 'allow_always',
        _meta: { 'agy.security.warning': { message: `${'!'.repeat(511)}\u{1F600} tail` } }
      }
    ]
  }
  expect(
    ANTIGRAVITY_ACP_DIALECT.request?.('session/request_permission', params)?.body
  ).toMatchObject({ kind: 'approval', description: '!'.repeat(511) })
})

// agy 1.5 sends an edit twice: the call carries it, and its completion repeats the file as a diff
// block. The collapsed tool run counted both, so two edited files read as four.
function editAndItsCompanionDiff(
  status: string,
  diffs: { path: string; oldText?: string; newText: string }[]
) {
  return [
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'e1',
      title: 'edit_file',
      kind: 'edit',
      status: 'pending',
      rawInput: { TargetFile: '/r/SOUL.md', TargetContent: 'a\n', ReplacementContent: 'b\n' }
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'e1',
      status,
      content: diffs.map((diff) => ({ type: 'diff', ...diff }))
    }
  ]
}

function keptDiffPaths(updates: object[]) {
  const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: ANTIGRAVITY_ACP_DIALECT })
  lane.openPrompt('p', 1)
  return updates.flatMap((update) =>
    lane
      .notification('session/update', { sessionId: 's', update }, 2)
      .flatMap((event) => ('body' in event && event.body.kind === 'diff' ? [event.body.path] : []))
  )
}

it("drops the diff block that repeats a completed agy edit's own call", () => {
  expect(
    keptDiffPaths(
      editAndItsCompanionDiff('completed', [{ path: '/r/SOUL.md', oldText: 'a\n', newText: 'b\n' }])
    )
  ).toEqual([])
})

it('keeps the companion diff when the call cannot show the edit', () => {
  expect(
    keptDiffPaths(
      editAndItsCompanionDiff('failed', [{ path: '/r/SOUL.md', oldText: 'a\n', newText: 'b\n' }])
    )
  ).toEqual(['/r/SOUL.md'])
  expect(
    keptDiffPaths(
      editAndItsCompanionDiff('completed', [
        { path: '/r/SOUL.md', oldText: 'a\n', newText: 'b\n' },
        { path: '/r/MEMORY.md', oldText: 'a\n', newText: 'b\n' }
      ])
    )
  ).toEqual(['/r/SOUL.md', '/r/MEMORY.md'])
})
