import { expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT, antigravityModelChoices } from './antigravity-dialect'
import { acpModelMenuModels } from '../options/acp-model-menu'
import { parseAgyModelListing } from '../../antigravity/antigravity-model-listing'

// `agy models` 1.5.18 lists the Orchestrator models unsuffixed (#50508). The realtime ACP menu
// carries each model itself, so the listing is read through options the way the chat reads it.
const ORCHESTRATOR_LISTING = [
  'gemini-4-neon-high\tGemini 4 Neon (High)',
  'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
  'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
  'gemini-4-neon-low\tGemini 4 Neon (Low)',
  'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
  'gemini-pro-orchestrator\tOrchestrator (Carbon)',
  'gemini-pro-orchestrator-argon\tOrchestrator (Argon)',
  // A model with no family variants and no Orchestrator id: this dialect has no menu for it.
  'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)'
].join('\n')

it('offers a thinking level on the unsuffixed Orchestrator models', () => {
  const listed = parseAgyModelListing(ORCHESTRATOR_LISTING)
  const efforts = (id: string) =>
    listed.find((model) => model.id === id)?.efforts.map(({ value }) => value)
  expect(efforts('gemini-pro-orchestrator-neon')).toEqual(['low', 'medium', 'high'])
  expect(efforts('gemini-pro-orchestrator')).toEqual(['low', 'medium', 'high'])
  expect(efforts('gemini-pro-orchestrator-argon')).toEqual(['low', 'medium', 'high'])
  // The level remains a launch argument, not part of the id the chat runs.
  expect(listed.find((model) => model.id === 'gemini-pro-orchestrator-neon')?.effortsKnown).toBe(
    undefined
  )
})

it('leaves a model it says nothing about unknown, not known-empty', () => {
  const model = parseAgyModelListing(ORCHESTRATOR_LISTING).find(
    (entry) => entry.id === 'gpt-oss-120b-medium'
  )
  expect(model).toMatchObject({ efforts: [], effortsKnown: false })
})

it('lets the running model keep the levels its live effort menu reports', () => {
  // agy can report a level the static menu does not know (`max`); the session can set that one,
  // so the picker must offer the live menu rather than the three static levels.
  const availableModels = ORCHESTRATOR_LISTING.split('\n').map((line) => {
    const [modelId, name] = line.split('\t')
    return { modelId, name }
  })
  const options = antigravityModelChoices(availableModels)
  const modelOption = {
    type: 'select' as const,
    id: 'model',
    name: 'Model',
    currentValue: 'gemini-pro-orchestrator',
    options: options.map(({ id, label }) => ({ value: id, name: label }))
  }
  const effortOption = {
    type: 'select' as const,
    id: 'thought_level',
    name: 'Thinking',
    currentValue: 'max',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'high', name: 'High' },
      { value: 'max', name: 'Max' }
    ]
  }
  const listed = acpModelMenuModels({
    dialect: ANTIGRAVITY_ACP_DIALECT,
    modelOption,
    effortOption,
    state: { availableModels, currentModelId: 'gemini-pro-orchestrator' },
    currentModel: 'gemini-pro-orchestrator'
  })
  expect(
    listed
      .find((model) => model.id === 'gemini-pro-orchestrator')
      ?.efforts.map(({ value }) => value)
  ).toEqual(['low', 'high', 'max'])
  // A model the session is not running keeps its advertised menu.
  expect(
    listed
      .find((model) => model.id === 'gemini-pro-orchestrator-neon')
      ?.efforts.map(({ value }) => value)
  ).toEqual(['low', 'medium', 'high'])
})

it('prefers listed gateway variants to default Orchestrator levels', () => {
  const family = 'gateway/gemini-pro-orchestrator'
  const availableModels = [family, `${family}:low`, `${family}:xhigh`].map((modelId) => ({
    modelId,
    name: modelId
  }))
  const models = acpModelMenuModels({
    dialect: ANTIGRAVITY_ACP_DIALECT,
    modelOption: null,
    effortOption: null,
    state: { availableModels, currentModelId: family },
    currentModel: family
  })
  expect(models.find((entry) => entry.id === family)?.efforts.map(({ value }) => value)).toEqual([
    'low',
    'xhigh'
  ])
})
