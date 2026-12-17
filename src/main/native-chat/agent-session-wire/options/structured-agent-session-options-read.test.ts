import { expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { OMP_ACP_DIALECT } from '../../../acp/acp-dialects/omp-dialect'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { parseAgyModelListing } from '../../../antigravity/antigravity-model-listing'
import { getAgentSessionOptionCatalog } from '../../../../shared/agent-session/options/agent-session-option-catalog'
import {
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState,
  type StructuredAgentSessionOptionState
} from '../../../../shared/agent-session/options/structured-agent-session-options'
import { antigravityCarriedLevel } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { structuredAgentSessionFirstFrameOptionState } from '../../../../shared/agent-session/options/view/structured-agent-session-first-frame'
import { structuredAgentSessionOptionSnapshot } from '../../../../shared/agent-session/options/view/structured-agent-session-option-snapshot'
import {
  structuredAgentSessionMessageSelection,
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionOptionView,
  structuredAgentSessionShownSnapshot
} from '../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { optionRefreshHost } from '../host/testing/structured-agent-session-option-refresh.test-fixture'
import { pickAgentSessionOption } from '../../../runtime/agent-session/records/agent-session-record-options'
import { commitAgentSessionProviderSwitch } from '../../../runtime/agent-session/records/agent-session-record-provider-switch'
import { claudeFallbackModelOptions } from '../../../claude/structured/launch/claude-structured-session-options'
import {
  hostTestCatalogReadOperation,
  hostTestOptionsReadStore,
  hostTestRestingOptionsJournal,
  hostTestRestingOptionsRecord
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { openJournalDomainDatabase } from '../../agent-session-journal/database/journal-domain-database'
import { runJournalTransaction } from '../../agent-session-journal/database/journal-database'
import { writeJournalDomainCurrentItem } from '../../agent-session-journal/journal-domain-current-item'
import { readJournalDomainItems } from '../../agent-session-journal/journal-sql-item-reads'
import { markPendingInteractionMode } from './structured-agent-session-interaction-mode-pending'
import { readStructuredAgentSessionOptions } from './structured-agent-session-options-read'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentJournalThreadGoal } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

// `agy models` 1.5.15 lists each level as its own id.
const LISTED = parseAgyModelListing(
  [
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
    'gemini-4-neon-low\tGemini 4 Neon (Low)',
    'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)'
  ].join('\n')
)

function antigravityHost(options: Record<string, string>) {
  const host = optionRefreshHost({
    provider: 'antigravity',
    options,
    definition: acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC)
  })
  host.models = LISTED
  return host
}

async function composer(options: Record<string, string>, models = LISTED) {
  const seed = getAgentSessionOptionCatalog('antigravity')!
  const host = antigravityHost(options)
  host.models = models
  const state = applyStructuredAgentSessionOptions(
    createStructuredAgentSessionOptionState('antigravity', seed),
    seed,
    await host.read()
  )
  const shown = Object.fromEntries(
    structuredAgentSessionOptionSnapshot(state).map((descriptor) => [
      descriptor.id,
      descriptor.kind.type === 'select'
        ? {
            current: descriptor.kind.currentValue,
            choices: descriptor.kind.choices.map((choice) => choice.value),
            settable: descriptor.settable
          }
        : null
    ])
  )
  return { shown, sent: structuredAgentSessionMessageSelection(state) }
}

it('shows a saved level id as its listed family and level, and sends both', async () => {
  const { shown, sent } = await composer({ model: 'gemini-4-neon-high' })
  expect(shown.model).toEqual({
    current: 'gemini-4-neon',
    choices: ['gemini-4-neon', 'gpt-oss-120b-medium'],
    settable: true
  })
  expect(shown.effort).toEqual({
    current: 'high',
    choices: ['low', 'medium', 'high'],
    settable: true
  })
  expect(sent).toEqual({ model: 'gemini-4-neon', effort: 'high' })
  expect((await composer({ model: 'gemini-4-neon-high', effort: 'low' })).sent).toEqual({
    model: 'gemini-4-neon',
    effort: 'low'
  })
})

it('keeps a model the listing does not group as its own row', async () => {
  for (const model of ['gemini-9-ultra-high', 'gpt-oss-120b-medium']) {
    const { shown, sent } = await composer({ model })
    expect(shown.model?.current).toBe(model)
    expect(shown.model?.choices).toContain(model)
    expect(sent.model).toBe(model)
  }
})

it("answers a live Antigravity chat's saved level id as the family row and level", async () => {
  const host = antigravityHost({ model: 'gemini-4-neon-high' })
  const family = host.models.find((row) => row.id === 'gemini-4-neon')!
  host.models = [family]
  host.live = { models: [family], current: { model: 'gemini-4-neon', effort: 'high' } }

  const { current, models } = await host.read()

  expect(models.map((row) => row.id)).toEqual(['gemini-4-neon'])
  expect(current).toMatchObject({
    model: 'gemini-4-neon',
    effort: 'high',
    acceptedInputSources: { model: 'saved', effort: 'saved' }
  })
  expect(host.record.options).toEqual({ model: 'gemini-4-neon-high' })
})

it('narrows live steering from declared capability and never widens it', async () => {
  const queueOnly = optionRefreshHost({
    provider: 'antigravity',
    options: {},
    definition: acpStructuredAgentDefinition({ ...ANTIGRAVITY_LAUNCH_SPEC, dialect: {} })
  })
  queueOnly.live = { models: [], current: {}, steering: 'inject' }
  expect((await queueOnly.read()).steering).toBe('queue')

  // Antigravity steers with a concurrent session/prompt.
  const agy = antigravityHost({})
  agy.live = { models: [], current: {}, steering: 'inject' }
  expect((await agy.read()).steering).toBe('inject')
  agy.live = { models: [], current: {}, steering: 'queue' }
  expect((await agy.read()).steering).toBe('queue')

  const omp = optionRefreshHost({
    provider: 'omp',
    options: {},
    definition: acpStructuredAgentDefinition({
      ...ANTIGRAVITY_LAUNCH_SPEC,
      agent: 'omp',
      dialect: OMP_ACP_DIALECT
    })
  })
  omp.live = { models: [], current: {}, steering: 'inject' }
  expect((await omp.read()).steering).toBe('inject')
  omp.live = { models: [], current: {}, steering: 'queue' }
  expect((await omp.read()).steering).toBe('queue')
})

it('projects Build/Plan only when a live OMP session advertises both mode choices', async () => {
  const omp = optionRefreshHost({
    provider: 'omp',
    options: {},
    definition: acpStructuredAgentDefinition({
      ...ANTIGRAVITY_LAUNCH_SPEC,
      agent: 'omp',
      dialect: OMP_ACP_DIALECT
    })
  })
  const seed = getAgentSessionOptionCatalog('omp')!
  const shown = async () => {
    const answer = await omp.read()
    const state = applyStructuredAgentSessionOptions(
      createStructuredAgentSessionOptionState('omp', seed),
      seed,
      answer
    )
    return {
      current: answer.current.interactionMode,
      descriptor: structuredAgentSessionOptionSnapshot(state).some(
        (entry) => entry.id === 'interactionMode'
      )
    }
  }

  // Before a child runs there is no live mode menu to contradict the definition.
  expect(await shown()).toEqual({ current: 'default', descriptor: true })
  // A live session without a mode select (or with only Default) advertises no Build/Plan control.
  omp.live = { models: [], current: {}, steering: 'queue' }
  expect(await shown()).toEqual({ current: undefined, descriptor: false })
  // Both choices advertised: the session's current mode is reflected.
  omp.live = { models: [], current: { interactionMode: 'plan' }, steering: 'queue' }
  expect(await shown()).toEqual({ current: 'plan', descriptor: true })
})

it('keeps a pending Build/Plan pick until the live session applies it', async () => {
  const omp = optionRefreshHost({
    provider: 'omp',
    options: {},
    definition: acpStructuredAgentDefinition({
      ...ANTIGRAVITY_LAUNCH_SPEC,
      agent: 'omp',
      dialect: OMP_ACP_DIALECT
    })
  })
  omp.live = { models: [], current: { interactionMode: 'default' }, steering: 'queue' }
  omp.record.options.interactionMode = 'plan'
  markPendingInteractionMode('session-1', 'plan')
  expect((await omp.read()).current.interactionMode).toBe('plan')

  // The applied mode matches the pending pick and clears the marker.
  omp.live = { models: [], current: { interactionMode: 'plan' }, steering: 'queue' }
  expect((await omp.read()).current.interactionMode).toBe('plan')
  // A later external mode change is visible once nothing is pending.
  omp.live = { models: [], current: { interactionMode: 'default' }, steering: 'queue' }
  expect((await omp.read()).current.interactionMode).toBe('default')
})

it('does not clear a newer pending pick from an older live snapshot', async () => {
  const omp = optionRefreshHost({
    provider: 'omp',
    options: {},
    definition: acpStructuredAgentDefinition({
      ...ANTIGRAVITY_LAUNCH_SPEC,
      agent: 'omp',
      dialect: OMP_ACP_DIALECT
    })
  })
  omp.live = { models: [], current: { interactionMode: 'plan' }, steering: 'queue' }
  const sampled = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let first = true
  omp.serialize = async (_sessionId, task) => {
    const result = await task()
    if (first) {
      first = false
      sampled.resolve()
      await release.promise
    }
    return result
  }
  const delayed = omp.read()
  await sampled.promise
  // A newer pick arrives after the old read sampled live Plan, and live has moved to Build.
  omp.live = { models: [], current: { interactionMode: 'default' }, steering: 'queue' }
  omp.record.options.interactionMode = 'plan'
  markPendingInteractionMode('session-1', 'plan')
  release.resolve()
  expect((await delayed).current.interactionMode).toBe('plan')
  expect((await omp.read()).current.interactionMode).toBe('plan')
})

const AGY_FAMILY_CATALOG = parseAgyModelListing(
  [
    'gemini-4-neon-xhigh\tGemini 4 Neon (Extra high)',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
    'gemini-4-neon-low\tGemini 4 Neon (Low)',
    'gemini-4-carbon-high\tGemini 4 Carbon (High)',
    'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
    'gemini-4-carbon-low\tGemini 4 Carbon (Low)',
    'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (Extra high)',
    'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
    'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
    'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)'
  ].join('\n')
)

it('shows the level a resting Antigravity chat resumes on, without sending it', async () => {
  const seed = getAgentSessionOptionCatalog('antigravity')!
  const resting = async (options: Record<string, string>, cursorModel: string) => {
    const host = antigravityHost(options)
    host.models = AGY_FAMILY_CATALOG
    host.record.providerHandleChain = [
      {
        origin: 'created',
        linkId: 'link-1',
        mintedAtFence: 1,
        observedAt: 1,
        handle: {
          transport: 'acp',
          agent: 'antigravity',
          nativeId: 'agy-1',
          resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: cursorModel })
        }
      }
    ]
    const answer = await host.read()
    const state = applyStructuredAgentSessionOptions(
      createStructuredAgentSessionOptionState('antigravity', seed),
      seed,
      answer
    )
    const effort = structuredAgentSessionShownSnapshot(state).find((entry) => entry.id === 'effort')
    return {
      effort: effort?.kind.type === 'select' ? effort.kind.currentValue : undefined,
      defaulted: answer.current.defaulted,
      sent: structuredAgentSessionMessageSelection(state)
    }
  }

  // Picked a family with no level: cold resume restores the cursor's gemini-4-neon-medium.
  expect(await resting({ model: 'gemini-4-neon' }, 'gemini-4-neon-medium')).toEqual({
    effort: 'medium',
    defaulted: ['effort'],
    sent: { model: 'gemini-4-neon' }
  })
  // A saved level wins, including one a saved level id carries.
  expect(
    (await resting({ model: 'gemini-4-neon', effort: 'low' }, 'gemini-4-neon-medium')).effort
  ).toBe('low')
  expect(await resting({ model: 'gemini-4-neon-high' }, 'gemini-4-neon-medium')).toMatchObject({
    effort: 'high',
    defaulted: []
  })
})

it('shows the level an idle Antigravity chat resumes on after its model was switched', async () => {
  const levels = (family: string, separator: string, ...names: string[]) =>
    names.map((level) => `${family}${separator}${level}\t${family} (${level})`)
  const models = parseAgyModelListing(
    [
      ...levels('gemini-4-neon', '-', 'xhigh', 'high', 'medium', 'low'),
      ...levels('gemini-4-carbon', '-', 'high', 'medium'),
      ...levels('gateway/custom', ':', 'high', 'medium', 'low')
    ].join('\n')
  )
  expect(models.map((model) => model.levelVariants)).toEqual([undefined, undefined, true])
  const resting = async (options: Record<string, string>, cursorModel: string, listed = models) => {
    const host = antigravityHost(options)
    host.models = listed
    host.record.providerHandleChain = [
      {
        origin: 'created',
        linkId: 'link-1',
        mintedAtFence: 1,
        observedAt: 1,
        handle: {
          transport: 'acp',
          agent: 'antigravity',
          nativeId: 'agy-1',
          resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: cursorModel })
        }
      }
    ]
    return (await host.read()).current
  }

  // agy keeps the level across the switch, or steps down to the nearest lower one offered.
  expect(await resting({ model: 'gemini-4-carbon' }, 'gemini-4-neon-medium')).toMatchObject({
    model: 'gemini-4-carbon',
    effort: 'medium',
    defaulted: ['effort']
  })
  expect((await resting({ model: 'gemini-4-carbon' }, 'gemini-4-neon-xhigh')).effort).toBe('high')
  // Nothing at or below the level it ran: what agy runs then is unprobed.
  expect((await resting({ model: 'gemini-4-carbon' }, 'gemini-4-neon-low')).effort).toBeUndefined()
  // A gateway's levels are separate models: a switch onto or off one carries no level.
  expect(
    (await resting({ model: 'gateway/custom' }, 'gemini-4-neon-medium')).effort
  ).toBeUndefined()
  expect(
    (await resting({ model: 'gemini-4-carbon' }, 'gateway/custom:medium')).effort
  ).toBeUndefined()
  // No saved model: the account's default can change after the chat ran.
  const carbonDefault = models.map((model) => ({
    ...model,
    isDefault: model.id === 'gemini-4-carbon'
  }))
  expect((await resting({}, 'gemini-4-neon-medium', carbonDefault)).effort).toBeUndefined()
})

// The catalog's saved settings fact: a new unpicked chat starts on Neon at High.
async function agySettingsState(options: Record<string, string>) {
  const seed = getAgentSessionOptionCatalog('antigravity')!
  const host = antigravityHost(options)
  host.models = AGY_FAMILY_CATALOG.map((model) =>
    model.id === 'gemini-4-neon' ? { ...model, isDefault: true, defaultEffort: 'high' } : model
  )
  return applyStructuredAgentSessionOptions(
    createStructuredAgentSessionOptionState('antigravity', seed),
    seed,
    { ...(await host.read()), sessionNeverStarted: true },
    { newLaunch: true }
  )
}

function shownEffort(state: StructuredAgentSessionOptionState) {
  const effort = structuredAgentSessionShownSnapshot(state).find((entry) => entry.id === 'effort')
  return effort?.kind.type === 'select'
    ? { value: effort.kind.currentValue, source: effort.valueSource }
    : null
}

it("shows the settings level only for an Antigravity chat that starts on the settings' model", async () => {
  const unpicked = await agySettingsState({})
  expect(shownEffort(unpicked)).toEqual({ value: 'high', source: 'default' })
  // A chat that already ran opened on the settings of its own start, which may since have changed.
  // An older host's answer has no start flag, so its chats count as started.
  const unknown = { value: undefined, source: 'unknown' }
  expect(shownEffort({ ...unpicked, sessionNeverStarted: false })).toEqual(unknown)
  expect(shownEffort({ ...unpicked, sessionNeverStarted: undefined })).toEqual(unknown)
})

it('holds the settings level, carried to its model, for an unstarted Antigravity chat', async () => {
  // Settings: Carbon at Medium. No options answer yet, as before a new chat's first message.
  const seed = getAgentSessionOptionCatalog('antigravity')!
  const firstFrame = (agent: 'antigravity' | 'opencode', newLaunch = true) =>
    structuredAgentSessionFirstFrameOptionState(
      agent,
      { ...seed, models: [] },
      {
        origin: 'probe',
        fetchedAt: 1,
        listingNamesConfiguredModel: true,
        models: [
          ...AGY_FAMILY_CATALOG,
          ...parseAgyModelListing(
            [
              'gemini-3.8-flash-high\tGemini 3.8 Flash (High)',
              'gemini-3.8-flash-low\tGemini 3.8 Flash (Low)',
              'gemini-pro-orchestrator\tGemini Pro Orchestrator'
            ].join('\n')
          )
        ].map((model) =>
          model.id === 'gemini-4-carbon'
            ? { ...model, isDefault: true, defaultEffort: 'medium' }
            : model
        )
      },
      { newLaunch }
    )
  const state = firstFrame('antigravity')
  const chat = (view: StructuredAgentSessionOptionState) => ({
    shown: shownEffort(view)?.value,
    sent: structuredAgentSessionMessageSelection(view)
  })
  const neon = { model: 'gemini-4-neon', effort: 'medium' }
  // However the model was set: a pick held before the chat exists, or the remembered model.
  expect(
    chat(structuredAgentSessionOptionView(state, undefined, { model: 'gemini-4-neon' }))
  ).toEqual({ shown: 'medium', sent: neon })
  expect(chat(structuredAgentSessionOptionView(state, { model: 'gemini-4-neon' }, {}))).toEqual({
    shown: 'medium',
    sent: neon
  })
  // Flash lacks Medium: agy rounds down. A model with no levels gets none.
  expect(
    chat(structuredAgentSessionOptionView(state, undefined, { model: 'gemini-3.8-flash' })).sent
  ).toEqual({ model: 'gemini-3.8-flash', effort: 'low' })
  expect(
    chat(structuredAgentSessionOptionView(state, undefined, { model: 'gemini-pro-orchestrator' }))
      .sent
  ).toEqual({ model: 'gemini-pro-orchestrator' })
  // The person's own level, a started chat, a resumed one before its answer and another agent
  // are left alone.
  expect(
    chat(
      structuredAgentSessionOptionView(state, undefined, { model: 'gemini-4-neon', effort: 'low' })
    ).sent
  ).toEqual({ model: 'gemini-4-neon', effort: 'low' })
  for (const other of [
    { ...state, optionsAnswerPresent: true as const, sessionNeverStarted: false },
    firstFrame('antigravity', false),
    firstFrame('opencode')
  ]) {
    expect(
      chat(structuredAgentSessionOptionView(other, undefined, { model: 'gemini-4-neon' })).sent
    ).toEqual({ model: 'gemini-4-neon' })
  }
  // Held as the model is: a remembered model's level is no pick.
  expect(
    structuredAgentSessionOptionView(state, { model: 'gemini-4-neon' }, {}).acceptedInputSources
  ).toMatchObject({ model: 'seeded', effort: 'seeded' })
  expect(antigravityCarriedLevel('ultra', ['low', 'high'])).toBeUndefined()
  // An answered, unstarted chat whose model is saved holds it too.
  const answered = structuredAgentSessionOptionView(
    await agySettingsState({ model: 'gemini-4-carbon' }),
    undefined,
    {}
  )
  expect(shownEffort(answered)?.value).toBe('high')
  // Created empty, it saved no level; its first message sends the one shown with its model.
  expect(structuredAgentSessionMessageSendControl(answered, false)).toEqual({
    selection: { model: 'gemini-4-carbon', effort: 'high' }
  })
})

it('keeps the literal effort pick across model picks and shows it only under a model that lists it', async () => {
  const host = antigravityHost({ model: 'gemini-4-neon', effort: 'xhigh' })
  host.models = AGY_FAMILY_CATALOG
  const pick = (key: string, value: string) => {
    const at = { sessionId: 'session-1', fence: host.record.lease.runtimeFence, models: undefined }
    const { options } = pickAgentSessionOption(host.record, { ...at, key, value, now: 2 })
    host.record.options = { ...options }
  }

  pick('model', 'gemini-4-carbon')
  expect(host.record.options).toEqual({ model: 'gemini-4-carbon', effort: 'xhigh' })
  const carbon = (await host.read()).current
  expect(carbon.effort).toBeUndefined()
  expect(carbon.acceptedInputSources).toEqual({ model: 'saved' })

  pick('model', 'gemini-4-neon')
  expect((await host.read()).current).toMatchObject({
    model: 'gemini-4-neon',
    effort: 'xhigh',
    acceptedInputSources: { model: 'saved', effort: 'saved' }
  })
})

it('reconciles unsupported saved effort and blocks cross-model live effort leakage on host readback', async () => {
  // The composer shows Carbon's own levels, with no appended xhigh stop.
  const { shown, sent } = await composer(
    { model: 'gemini-4-carbon', effort: 'xhigh' },
    AGY_FAMILY_CATALOG
  )
  expect(shown.effort?.choices).toEqual(['low', 'medium', 'high'])
  expect(shown.effort?.current).not.toBe('xhigh')
  expect(sent).toEqual({ model: 'gemini-4-carbon' })

  const host = antigravityHost({ model: 'gemini-4-carbon', effort: 'xhigh' })
  host.models = AGY_FAMILY_CATALOG
  host.live = {
    models: AGY_FAMILY_CATALOG,
    current: { model: 'gemini-4-carbon', effort: 'high', confirmed: ['model', 'effort'] }
  }
  expect((await host.read()).current).toMatchObject({
    model: 'gemini-4-carbon',
    effort: 'high',
    acceptedInputSources: { model: 'saved' },
    confirmed: ['model', 'effort']
  })

  // A busy child still running Neon xhigh must not bleed xhigh onto newly selected Carbon.
  host.live = {
    models: AGY_FAMILY_CATALOG,
    current: { model: 'gemini-4-neon', effort: 'xhigh', confirmed: ['model', 'effort'] }
  }
  const busy = await host.read()
  expect(busy.current.model).toBe('gemini-4-carbon')
  expect(busy.current.effort).toBeUndefined()
  expect(busy.current.acceptedInputSources).toEqual({ model: 'saved' })

  // The selected model's own confirmed report stands even where its listing row lacks the level.
  host.live = {
    models: AGY_FAMILY_CATALOG,
    current: { model: 'gemini-4-carbon', effort: 'xhigh', confirmed: ['model', 'effort'] }
  }
  expect((await host.read()).current.effort).toBe('xhigh')

  // At rest, a new chat seeded with standalone xhigh opening on default Carbon drops xhigh.
  const seeded = antigravityHost({ effort: 'xhigh' })
  seeded.models = AGY_FAMILY_CATALOG.map((row) => ({
    ...row,
    isDefault: row.id === 'gemini-4-carbon'
  }))
  const resting = await seeded.read()
  expect(resting.current.model).toBe('gemini-4-carbon')
  expect(resting.current.effort).toBeUndefined()
  expect(resting.current.acceptedInputSources).toEqual({})

  // Cold/unknown catalogs never strip saved effort.
  const cold = antigravityHost({ model: 'gemini-4-carbon', effort: 'xhigh' })
  cold.modelCatalog = {
    captureRead: hostTestCatalogReadOperation,
    read: async () => ({ origin: 'unknown' })
  }
  expect((await cold.read()).current.effort).toBe('xhigh')
})

it('reconciles unsupported Claude effort while keeping chatEfforts', async () => {
  const levels = (values: string[]) => values.map((value) => ({ value, label: value }))
  const claudeModels = [
    {
      id: 'opus',
      resolvedModel: 'claude-opus-5-5',
      label: 'Opus',
      isDefault: false,
      efforts: levels(['low', 'medium', 'high', 'xhigh', 'max']),
      chatEfforts: [{ value: 'ultracode', label: 'Ultracode' }]
    },
    {
      id: 'haiku',
      resolvedModel: 'claude-haiku-4-5',
      label: 'Haiku',
      isDefault: false,
      efforts: []
    }
  ]
  const haikuHost = optionRefreshHost({
    provider: 'claude',
    options: { model: 'haiku', effort: 'ultracode' },
    definition: CLAUDE_STRUCTURED_AGENT
  })
  haikuHost.models = claudeModels
  const haikuRead = await haikuHost.read()
  expect(haikuRead.current.model).toBe('haiku')
  expect(haikuRead.current.effort).toBeUndefined()
  expect(haikuRead.current.acceptedInputSources).toEqual({ model: 'saved', fastMode: 'policy' })

  const opusHost = optionRefreshHost({
    provider: 'claude',
    options: { model: 'opus', effort: 'ultracode' },
    definition: CLAUDE_STRUCTURED_AGENT
  })
  opusHost.models = claudeModels
  expect((await opusHost.read()).current).toMatchObject({
    model: 'opus',
    effort: 'ultracode',
    acceptedInputSources: { model: 'saved', effort: 'saved' }
  })
})

it("keeps a live Claude alias model's reported effort with no saved effort", async () => {
  const rows = claudeFallbackModelOptions()
  const host = optionRefreshHost({
    provider: 'claude',
    options: { model: 'opus' },
    definition: CLAUDE_STRUCTURED_AGENT
  })
  host.models = rows
  host.live = {
    models: rows,
    current: { model: 'claude-opus-5-5', effort: 'max', confirmed: ['model', 'effort'] }
  }
  expect((await host.read()).current).toMatchObject({ model: 'opus', effort: 'max' })
})

it('hides a pre-switch Codex goal after switching to Claude and restores it on switch-back before sending', async () => {
  const sessionId = 'session-1'
  const target = { sessionId, epoch: 'epoch-1' }
  const goal: AgentJournalThreadGoal = {
    objective: 'Ship the fix cleanly',
    status: 'active',
    tokenBudget: null,
    tokensUsed: 50,
    timeUsedSeconds: 10,
    createdAt: 1000,
    updatedAt: 1000
  }
  const { db } = openJournalDomainDatabase(':memory:')
  try {
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: 'codex:goal-1',
          sequence: 1,
          revision: 1,
          observedAt: 1000,
          body: {
            kind: 'status',
            text: goal.objective,
            threadGoal: { state: 'set', goal }
          }
        },
        hidden: false,
        ownerFence: 2
      })
    })

    const codexHome = { variable: 'CODEX_HOME', path: '/homes/codex' } as const
    const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/claude' } as const
    let record: AgentSessionRecord = {
      ...hostTestRestingOptionsRecord(sessionId),
      provider: 'codex',
      accountHome: codexHome,
      lease: { ...hostTestRestingOptionsRecord(sessionId).lease, runtimeFence: 2 }
    }
    const definitionFor = (agent: string) =>
      agent === 'codex' ? CODEX_STRUCTURED_AGENT : CLAUDE_STRUCTURED_AGENT

    const read = async () => {
      const baseJournal = hostTestRestingOptionsJournal()
      const journal = {
        ...baseJournal,
        reads: {
          ...baseJournal.reads,
          threadGoalSource: async () => {
            const result = readJournalDomainItems(db, target, { kind: 'thread-goal-source' })
            if (result.kind !== 'thread-goal-source') {
              throw new Error('unexpected read result')
            }
            return result.source
          }
        }
      }
      const conversation = { child: null, params: { provider: record.provider }, journal }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readStructuredAgentSessionOptions only reads these ports.
      const context = {
        deps: {
          adapter: {},
          agents: {
            definition: definitionFor,
            capabilities: (agent: string) => definitionFor(agent).capabilities
          },
          store: hostTestOptionsReadStore(() => record),
          modelCatalog: {
            captureRead: hostTestCatalogReadOperation,
            read: async () => ({ origin: 'probe' as const, fetchedAt: 1, models: [] })
          }
        },
        serialize: (_id: string, task: () => Promise<unknown>) => task(),
        openConversation: async () => conversation,
        conversation: async () => conversation
      } as unknown as StructuredAgentSessionMutationContext
      return readStructuredAgentSessionOptions(context, sessionId, { readsWithoutModel: true })
    }

    // Before switch, Codex owns the active goal.
    expect((await read()).threadGoal?.current).toEqual(goal)

    // Switch Codex -> Claude: boundary fence advances past the goal's owner_fence.
    record = commitAgentSessionProviderSwitch(record, {
      provider: 'claude',
      accountHome: claudeHome,
      switchBoundaryOperationId: 'switch-op-1',
      handoff: {
        fromProvider: 'codex',
        toProvider: 'claude',
        contextRequired: true,
        switchedAt: 2000,
        switchBoundaryOperationId: 'switch-op-1',
        previousHandleChain: [],
        previousAccountHome: codexHome,
        previousContextBoundary: record.providerContextBoundary
      },
      now: 2000
    })
    expect(record.providerContextBoundary?.afterFence).toBe(3)
    expect((await read()).reportedThreadGoal?.current).toBeNull()

    // Switch back Claude -> Codex before sending: restores previous boundary, goal returns.
    record = commitAgentSessionProviderSwitch(record, {
      provider: 'codex',
      accountHome: codexHome,
      restorePrevious: true,
      now: 2500
    })
    expect(record.providerContextBoundary).toBeUndefined()
    expect((await read()).threadGoal?.current).toEqual(goal)
  } finally {
    db.close()
  }
})
