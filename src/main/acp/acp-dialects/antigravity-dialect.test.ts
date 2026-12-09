import { expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT, antigravityListedFamilySelection } from './antigravity-dialect'
import { acpConcreteModelId } from '../options/acp-model-menu'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { applyAcpSessionOption } from '../options/acp-session-option-write'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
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

// agy lists grouped gateway selectors, but reports thought levels only for the running model.
it('gives a grouped gateway selector the efforts of the family its display name names', () => {
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'] as const
  const title = (level: string) => `${level[0].toUpperCase()}${level.slice(1)}`
  const options = new AcpStructuredOptions(ANTIGRAVITY_ACP_DIALECT)
  options.adoptSession(
    {
      models: {
        currentModelId: 'gemini-4-neon-·-copilot',
        availableModels: [
          ...levels.map((level) => ({
            modelId: `copilot/gpt-6.2-sol:${level}`,
            name: `GPT-6.2 Sol · Copilot (${title(level)})`
          })),
          ...levels.map((level) => ({
            modelId: `gemini-4-neon:${level}`,
            name: `Gemini 4 Neon (${title(level)})`
          }))
        ]
      },
      configOptions: [
        {
          id: 'model',
          category: 'model',
          name: 'Model',
          type: 'select',
          currentValue: 'gemini-4-neon-·-copilot',
          options: [
            { value: 'gemini-4-neon-·-copilot', name: 'Gemini 4 Neon · Copilot' },
            { value: 'gpt-6.2-sol-·-copilot', name: 'GPT-6.2 Sol · Copilot' }
          ]
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          name: 'Thinking Level',
          type: 'select',
          currentValue: 'low',
          options: levels.map((level) => ({ value: level, name: title(level) }))
        }
      ]
    },
    'new'
  )
  const grouped = options.read().models.find((model) => model.id === 'gpt-6.2-sol-·-copilot')
  expect(grouped?.efforts.map((effort) => effort.value)).toEqual([...levels])
})
