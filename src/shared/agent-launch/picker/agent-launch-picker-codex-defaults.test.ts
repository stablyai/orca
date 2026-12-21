import { expect, it } from 'vitest'
import { applyCodexConfiguredLaunchDefaults } from '../../../main/codex/structured/launch/codex-configured-launch-defaults'
import {
  agentPickerDraft,
  agentPickerFreshLaunchInputs,
  codexChatPickDefaults,
  type AgentPickerEntry
} from './agent-launch-picker'
import { applyAgentPickerEdit } from './agent-launch-picker-edits'

const BASE_MODELS = [
  {
    id: 'gpt-6.1-sol',
    label: 'GPT-6.1-Sol',
    isDefault: true,
    defaultEffort: 'medium',
    declaredDefaultEffort: 'medium',
    serviceTiers: [{ value: 'fast', label: 'Fast' }],
    supportsFastMode: true,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra high' }
    ]
  },
  {
    id: 'gpt-6.3-astra',
    label: 'GPT-6.3-Astra',
    isDefault: false,
    defaultEffort: 'medium',
    declaredDefaultEffort: 'medium',
    serviceTiers: [{ value: 'fast', label: 'Fast' }],
    supportsFastMode: true,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'Extra high' }
    ]
  }
]

const modelsWithPriority = applyCodexConfiguredLaunchDefaults(BASE_MODELS, {
  model: 'gpt-6.1-sol',
  effort: 'xhigh',
  serviceTier: 'priority'
})

const codexEntry = (overrides: Partial<AgentPickerEntry> = {}): AgentPickerEntry => ({
  agent: 'codex',
  label: 'Codex',
  rows: [{ kind: 'chat', agent: 'codex' }],
  surfaces: ['chat', 'terminal'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog: {
    origin: 'probe',
    fetchedAt: 1,
    listingNamesConfiguredModel: true,
    models: modelsWithPriority
  },
  coherentCatalog: true,
  catalogRead: 'settled',
  ...overrides
})

const chat = { surface: 'chat' as const, executionHostId: 'local' as const }

it('pins displayed Medium effort and Standard speed on explicit non-default Codex picks, including during cached catalog refresh', () => {
  const entry = codexEntry()
  const pickedAstra = applyAgentPickerEdit(entry, agentPickerDraft(entry, 'chat'), {
    kind: 'choice',
    patch: { model: 'gpt-6.3-astra' }
  })
  expect(agentPickerFreshLaunchInputs(pickedAstra, chat, entry).sessionOptions).toEqual({
    model: 'gpt-6.3-astra',
    effort: 'medium',
    serviceTier: 'default'
  })

  const refreshing = codexEntry({
    catalogRead: 'pending',
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      listingInProgress: true,
      models: modelsWithPriority
    }
  })
  expect(agentPickerFreshLaunchInputs(pickedAstra, chat, refreshing).sessionOptions).toEqual({
    model: 'gpt-6.3-astra',
    effort: 'medium',
    serviceTier: 'default'
  })
})

it('preserves configured Fast on explicit default-model picks and omits serviceTier when config is not Fast', () => {
  const entry = codexEntry()
  const pickedSol = applyAgentPickerEdit(entry, agentPickerDraft(entry, 'chat'), {
    kind: 'choice',
    patch: { model: 'gpt-6.1-sol' }
  })
  expect(agentPickerFreshLaunchInputs(pickedSol, chat, entry).sessionOptions).toEqual({
    model: 'gpt-6.1-sol',
    effort: 'xhigh'
  })

  // Config-only non-Fast tiers (e.g. flex) or catalogs without defaultFastMode keep serviceTier omitted.
  const flexModels = applyCodexConfiguredLaunchDefaults(BASE_MODELS, {
    model: 'gpt-6.1-sol',
    effort: 'xhigh',
    serviceTier: 'flex'
  })
  const flexEntry = codexEntry({
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      listingNamesConfiguredModel: true,
      models: flexModels
    }
  })
  const pickedAstra = applyAgentPickerEdit(flexEntry, agentPickerDraft(flexEntry, 'chat'), {
    kind: 'choice',
    patch: { model: 'gpt-6.3-astra' }
  })
  expect(agentPickerFreshLaunchInputs(pickedAstra, chat, flexEntry).sessionOptions).toEqual({
    model: 'gpt-6.3-astra',
    effort: 'medium'
  })
})

it('preserves same-model Settings options and handles switching away from another Settings model', () => {
  const settingsMatch = codexEntry({
    structured: { model: 'gpt-6.3-astra', options: { effort: 'low', serviceTier: 'fast' } }
  })
  const rePicked = applyAgentPickerEdit(settingsMatch, agentPickerDraft(settingsMatch, 'chat'), {
    kind: 'choice',
    patch: { model: 'gpt-6.3-astra' }
  })
  expect(agentPickerFreshLaunchInputs(rePicked, chat, settingsMatch).sessionOptions).toEqual({
    model: 'gpt-6.3-astra',
    effort: 'low',
    serviceTier: 'fast'
  })

  const settingsOther = codexEntry({
    structured: { model: 'gpt-6.1-sol', options: { effort: 'xhigh', serviceTier: 'fast' } }
  })
  const switched = applyAgentPickerEdit(settingsOther, agentPickerDraft(settingsOther, 'chat'), {
    kind: 'choice',
    patch: { model: 'gpt-6.3-astra' }
  })
  expect(agentPickerFreshLaunchInputs(switched, chat, settingsOther).sessionOptions).toEqual({
    model: 'gpt-6.3-astra',
    serviceTier: 'default'
  })
  expect(codexChatPickDefaults(settingsOther, switched, { ignoreEffortDelegation: true })).toEqual({
    effort: 'medium',
    serviceTier: 'default'
  })
})

it('does not override effort or speed owned by Settings Arguments', () => {
  const entry = codexEntry({ arguments: '-c model_reasoning_effort="high" -c service_tier="fast"' })
  const pickedAstra = applyAgentPickerEdit(entry, agentPickerDraft(entry, 'chat'), {
    kind: 'choice',
    patch: { model: 'gpt-6.3-astra' }
  })
  expect(agentPickerFreshLaunchInputs(pickedAstra, chat, entry).sessionOptions).toEqual({
    model: 'gpt-6.3-astra'
  })

  // A model-only flag or unrelated POSIX escape in Settings Arguments does not own effort or speed.
  const modelOnlyArgs = codexEntry({ arguments: "-m gpt-6.1-sol --add-dir /tmp/foo\\'s" })
  const pickedWithModelArg = applyAgentPickerEdit(
    modelOnlyArgs,
    agentPickerDraft(modelOnlyArgs, 'chat'),
    { kind: 'choice', patch: { model: 'gpt-6.3-astra' } }
  )
  expect(
    agentPickerFreshLaunchInputs(pickedWithModelArg, chat, modelOnlyArgs).sessionOptions
  ).toEqual({ model: 'gpt-6.3-astra', effort: 'medium', serviceTier: 'default' })

  // Terminal-lane draft.arguments left over from toggling Fast before switching models do not suppress chat defaults.
  const toggledThenSwitched = applyAgentPickerEdit(
    codexEntry(),
    applyAgentPickerEdit(
      codexEntry(),
      applyAgentPickerEdit(codexEntry(), agentPickerDraft(codexEntry(), 'chat'), {
        kind: 'choice',
        patch: { model: 'gpt-6.1-sol' }
      }),
      { kind: 'speed', key: 'serviceTier', value: 'default', model: 'gpt-6.1-sol' }
    ),
    { kind: 'choice', patch: { model: 'gpt-6.3-astra' } }
  )
  expect(
    agentPickerFreshLaunchInputs(toggledThenSwitched, chat, codexEntry()).sessionOptions
  ).toEqual({ model: 'gpt-6.3-astra', effort: 'medium', serviceTier: 'default' })
})
