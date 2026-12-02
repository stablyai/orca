import { expect, it } from 'vitest'
import { antigravityListedFamilySelection } from './antigravity-dialect'
import { acpConcreteModelId } from '../options/acp-model-menu'
import { parseAgyModelListing } from '../../antigravity/antigravity-model-listing'
import { composeAntigravityLaunchModel } from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'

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

it('folds colon-suffixed gateway variants into their family even when the base model is listed', () => {
  const withBase = parseAgyModelListing(
    [
      'magpie/copilot/gemini-4-neon\tmagpie/copilot/gemini-4-neon',
      'magpie/copilot/gemini-4-neon:low\tmagpie/copilot/gemini-4-neon:low',
      'magpie/copilot/gemini-4-neon:medium\tmagpie/copilot/gemini-4-neon:medium',
      'magpie/copilot/gemini-4-neon:high\tmagpie/copilot/gemini-4-neon:high',
      'magpie/copilot/gemini-4-neon:xhigh\tmagpie/copilot/gemini-4-neon:xhigh'
    ].join('\n')
  )
  expect(withBase.map((m) => m.id)).toEqual(['magpie/copilot/gemini-4-neon'])
  expect(withBase[0]?.efforts.map((e) => e.value)).toEqual(['low', 'medium', 'high', 'xhigh'])
  expect(
    antigravityListedFamilySelection(
      { model: 'magpie/copilot/gemini-4-neon:high', effort: 'high' },
      withBase
    )
  ).toEqual({ model: 'magpie/copilot/gemini-4-neon', effort: 'high' })

  const withoutBase = parseAgyModelListing(
    [
      'magpie/copilot/gemini-4-neon:low\tmagpie/copilot/gemini-4-neon (Low)',
      'magpie/copilot/gemini-4-neon:high\tmagpie/copilot/gemini-4-neon (High)'
    ].join('\n')
  )
  expect(withoutBase.map((m) => m.id)).toEqual(['magpie/copilot/gemini-4-neon'])
  expect(withoutBase[0]?.efforts).toEqual([
    { value: 'low', label: 'Low' },
    { value: 'high', label: 'High' }
  ])

  const mixed = parseAgyModelListing(
    [
      'gateway/model\tgateway/model',
      'gateway/model:low\tgateway/model:low',
      'gateway/model:medium\tgateway/model:medium',
      'gateway/model-high\tgateway/model-high'
    ].join('\n')
  )
  expect(mixed.map((m) => m.id)).toEqual(['gateway/model', 'gateway/model-high'])
  expect(mixed[0]?.efforts.map((e) => e.value)).toEqual(['low', 'medium'])
})

it('preserves the original colon or hyphen separator when resolving concrete and launch model ids', () => {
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
  expect(acpConcreteModelId('magpie/copilot/gemini-4-neon', 'high', state)).toBe(
    'magpie/copilot/gemini-4-neon:high'
  )
  expect(acpConcreteModelId('gemini-4-argon', 'high', state)).toBe('gemini-4-argon-high')
  expect(acpConcreteModelId('gemini-3.5-flash', 'low', state)).toBe('gemini-3.5-flash')
  expect(composeAntigravityLaunchModel('magpie/copilot/gemini-4-neon:high', 'low')).toBe(
    'magpie/copilot/gemini-4-neon'
  )
  expect(composeAntigravityLaunchModel('magpie/copilot/gemini-4-neon:high', 'high')).toBe(
    'magpie/copilot/gemini-4-neon:high'
  )
})
