import { expect, it } from 'vitest'
import {
  ANTIGRAVITY_ACP_DIALECT,
  antigravityListedFamilySelection,
  antigravityModelChoices
} from './antigravity-dialect'
import { acpConcreteModelId, acpModelMenuModels } from '../options/acp-model-menu'
import { acpConfiguredSelection } from '../options/acp-new-session-model'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { composeAntigravityLaunchModel } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { structuredLaunchModelSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'

// `agy models` 1.5.14: gemini-3.5-flash is a model itself, so its levels stay their own rows.
const AVAILABLE_MODELS = [
  { modelId: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' },
  { modelId: 'gemini-4-argon-medium', name: 'Gemini 4 Argon (Medium)' },
  { modelId: 'gemini-4-argon-low', name: 'Gemini 4 Argon (Low)' },
  { modelId: 'gemini-3.5-flash-medium', name: 'Gemini 3.5 Flash (Medium)' },
  { modelId: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash (High)' },
  { modelId: 'gemini-3.5-flash-low', name: 'Gemini 3.5 Flash (Low)' },
  { modelId: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)' }
]
const LISTED = acpModelMenuModels({
  dialect: ANTIGRAVITY_ACP_DIALECT,
  modelOption: {
    type: 'select',
    id: 'model',
    name: 'Model',
    currentValue: '',
    options: antigravityModelChoices(AVAILABLE_MODELS).map(({ id, label }) => ({
      value: id,
      name: label
    }))
  },
  effortOption: null,
  state: { availableModels: AVAILABLE_MODELS, currentModelId: '' },
  currentModel: undefined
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

it('resolves configured labels from config-option catalogs without overriding ids or ambiguity', () => {
  const modelOption: SessionConfigOption = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'gemini-4-carbon',
    options: [
      { value: 'gemini-4-carbon', name: 'Gemini Carbon' },
      { value: 'gemini-pro-orchestrator', name: 'Orchestrator' },
      { value: 'duplicate-a', name: 'Shared' },
      { value: 'duplicate-b', name: 'Shared' },
      { value: 'collision-label', name: 'Collision' },
      { value: 'Collision', name: 'Exact id' }
    ]
  }
  const listed = acpModelMenuModels({
    dialect: ANTIGRAVITY_ACP_DIALECT,
    modelOption,
    effortOption: null,
    state: null,
    currentModel: undefined
  })

  expect(
    acpConfiguredSelection(ANTIGRAVITY_ACP_DIALECT, 'Orchestrator', undefined, listed)
  ).toEqual({ model: 'gemini-pro-orchestrator' })
  expect(
    acpConfiguredSelection(ANTIGRAVITY_ACP_DIALECT, 'gemini-pro-orchestrator', undefined, listed)
  ).toEqual({ model: 'gemini-pro-orchestrator' })
  expect(
    acpConfiguredSelection(ANTIGRAVITY_ACP_DIALECT, 'Shared', undefined, listed)
  ).toBeUndefined()
  expect(acpConfiguredSelection(ANTIGRAVITY_ACP_DIALECT, 'Collision', undefined, listed)).toEqual({
    model: 'Collision'
  })

  const legacy = [{ modelId: 'legacy-orchestrator', name: 'Orchestrator' }]
  const legacyListed = acpModelMenuModels({
    dialect: ANTIGRAVITY_ACP_DIALECT,
    modelOption: null,
    effortOption: null,
    state: { currentModelId: 'legacy-orchestrator', availableModels: legacy },
    currentModel: undefined
  })
  expect(
    acpConfiguredSelection(ANTIGRAVITY_ACP_DIALECT, 'Orchestrator', legacy, legacyListed)
  ).toEqual({
    model: 'legacy-orchestrator'
  })
  expect(
    acpConfiguredSelection(
      ANTIGRAVITY_ACP_DIALECT,
      'Orchestrator',
      [{ modelId: 'other', name: 'Other' }],
      listed
    )
  ).toBeUndefined()
})
