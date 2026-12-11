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
  commitStructuredAgentSessionOptionValues,
  createStructuredAgentSessionOptionState,
  type StructuredAgentSessionOptionState
} from '../../../../shared/agent-session/options/structured-agent-session-options'
import { structuredAgentSessionOptionSnapshot } from '../../../../shared/agent-session/options/view/structured-agent-session-option-snapshot'
import {
  structuredAgentSessionMessageSelection,
  structuredAgentSessionShownSnapshot
} from '../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { createStructuredSessionSelectionController } from '../../../../shared/agent-session/options/selection/structured-agent-session-selection-operations'
import { createStructuredAgentSessionOptionsWriteOwner } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-options-write-owner'
import { cloneStructuredAgentSessionOptionRecord } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-option-state'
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

const AGY_FAMILY_LINES = [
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
]
const AGY_FAMILY_CATALOG = parseAgyModelListing(AGY_FAMILY_LINES.join('\n'))

it('shows the level a resting Antigravity chat resumes on, without sending it', async () => {
  const seed = getAgentSessionOptionCatalog('antigravity')!
  const resting = async (
    options: Record<string, string>,
    cursorModel: string,
    models = AGY_FAMILY_CATALOG
  ) => {
    const host = antigravityHost(options)
    host.models = models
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
  // A model picked since it last ran resumes on the cursor's level as agy carries it: as is where
  // offered, else rounded down (Carbon has no Extra high). Still shown, not sent.
  expect(await resting({ model: 'gemini-4-carbon' }, 'gemini-4-neon-medium')).toEqual({
    effort: 'medium',
    defaulted: ['effort'],
    sent: { model: 'gemini-4-carbon' }
  })
  expect((await resting({ model: 'gemini-4-carbon' }, 'gemini-4-neon-xhigh')).effort).toBe('high')
  // An unsaved model may not be the one resume runs, so nothing is carried onto it.
  const carbonDefault = AGY_FAMILY_CATALOG.map((row) => ({
    ...row,
    isDefault: row.id === 'gemini-4-carbon'
  }))
  expect((await resting({}, 'gemini-4-neon-xhigh', carbonDefault)).effort).toBeUndefined()
  const more = parseAgyModelListing(
    [
      ...AGY_FAMILY_LINES,
      'acme-9:low\tAcme 9 (Low)',
      'acme-9:high\tAcme 9 (High)',
      'gemini-4-ion-xhigh\tGemini 4 Ion (Extra high)',
      'gemini-4-ion-high\tGemini 4 Ion (High)'
    ].join('\n')
  )
  // With no lower level offered, which one agy runs is unprobed, so none is shown.
  expect(
    (await resting({ model: 'gemini-4-ion' }, 'gemini-4-neon-low', more)).effort
  ).toBeUndefined()
  // A gateway's ":<level>" ids are separate models: no level carries onto or off them.
  expect((await resting({ model: 'acme-9' }, 'gemini-4-neon-high', more)).effort).toBeUndefined()
  expect((await resting({ model: 'gemini-4-carbon' }, 'acme-9:high', more)).effort).toBeUndefined()
})

// The catalog's saved settings facts: a new unpicked chat starts on `row` at `level`. A declaration
// is in memory only, from a discovery in this process; a restart drops it.
// A family offering only Low and High, and a model agy lists with no levels.
const AGY_EXTRA_MODELS = parseAgyModelListing(
  [
    'gemini-3.8-flash-high\tGemini 3.8 Flash (High)',
    'gemini-3.8-flash-low\tGemini 3.8 Flash (Low)',
    'gemini-pro-orchestrator\tGemini Pro Orchestrator'
  ].join('\n')
)

async function agySettingsState(
  options: Record<string, string>,
  {
    row = 'gemini-4-neon',
    level = 'high',
    declared
  }: { row?: string; level?: string; declared?: string } = {}
) {
  const seed = getAgentSessionOptionCatalog('antigravity')!
  const host = antigravityHost(options)
  host.models = [...AGY_FAMILY_CATALOG, ...AGY_EXTRA_MODELS].map((model) =>
    model.id === row
      ? { ...model, isDefault: true, defaultEffort: level, declaredDefaultEffort: declared }
      : model
  )
  return applyStructuredAgentSessionOptions(
    createStructuredAgentSessionOptionState('antigravity', seed),
    seed,
    await host.read(),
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
  expect(shownEffort({ ...unpicked, sessionNeverStarted: true, defaultsUnsent: true })).toEqual({
    value: 'high',
    source: 'default'
  })
  // A chat that already ran opened on the settings of its own start, which may since have changed.
  const unknown = { value: undefined, source: 'unknown' }
  expect(shownEffort({ ...unpicked, sessionNeverStarted: false })).toEqual(unknown)
  expect(shownEffort({ ...unpicked, defaultsUnsent: true })).toEqual(unknown)
  // Right after a discovery the in-memory declaration names the settings level; it is no fact
  // about a started chat either.
  const declared = await agySettingsState({}, { declared: 'high' })
  expect(shownEffort({ ...declared, sessionNeverStarted: false })).toEqual(unknown)
  // A picked model opens at agy's own level, not the settings' one, until the chat reports it.
  expect(
    shownEffort(await agySettingsState({ model: 'gemini-4-neon' }, { declared: 'high' }))
  ).toEqual(unknown)
})

it('pins the level agy would carry when an unstarted Antigravity chat picks a model', async () => {
  // One composer: each pick reads the view with the picks so far, as the desktop and phone do.
  const composer = (initial: StructuredAgentSessionOptionState) => {
    const remembered: string[] = []
    const controller = createStructuredSessionSelectionController((picks) =>
      remembered.push(...picks.map((pick) => `${pick.optionId}=${String(pick.value)}`))
    )
    const view = () =>
      commitStructuredAgentSessionOptionValues(
        { ...initial, record: cloneStructuredAgentSessionOptionRecord(initial.record) },
        controller.overlay()
      )
    const writer = createStructuredAgentSessionOptionsWriteOwner(() => ({
      controller,
      record: initial.record,
      view: view(),
      snapshot: structuredAgentSessionOptionSnapshot(view()),
      ready: true,
      providerStarting: false,
      existingChat: false,
      isCurrentContext: () => true,
      flush: () => {},
      queues: true,
      revalidate: () => {},
      revalidateOn: 'settled' as const
    }))
    return {
      pick: async (model: string) => {
        expect(await writer.setOption('model', model)).toBe(true)
        return controller.overlay()
      },
      accept: () => {
        for (const operation of controller.pending()) {
          controller.settle(operation, {
            kind: 'accepted',
            options: { [operation.key]: operation.value }
          })
        }
        return remembered
      }
    }
  }

  // Unpicked on Carbon at Medium: agy carries Medium to Neon, so the pick pins it and sends it.
  const carbonMedium = await agySettingsState({}, { row: 'gemini-4-carbon', level: 'medium' })
  const chat = composer(carbonMedium)
  expect(await chat.pick('gemini-4-neon')).toEqual({ model: 'gemini-4-neon', effort: 'medium' })
  // Flash lacks Medium: agy rounds down, and the held Medium never reaches Flash.
  expect(await chat.pick('gemini-3.8-flash')).toEqual({ model: 'gemini-3.8-flash', effort: 'low' })
  // A model with no levels drops the level instead of sending one it lacks.
  expect(await chat.pick('gemini-pro-orchestrator')).toEqual({ model: 'gemini-pro-orchestrator' })
  // Only the person's model pick is remembered, never a pinned level.
  expect(chat.accept()).toEqual(['model=gemini-pro-orchestrator'])

  // agy runs Extra high on Carbon as High (probed), so that is the level pinned.
  const neonXhigh = await agySettingsState({}, { level: 'xhigh' })
  expect(await composer(neonXhigh).pick('gemini-4-carbon')).toEqual({
    model: 'gemini-4-carbon',
    effort: 'high'
  })
  // A started chat's level is the reported one; an offered own pick stays as it is.
  expect(
    await composer({ ...carbonMedium, sessionNeverStarted: false }).pick('gemini-4-neon')
  ).toEqual({ model: 'gemini-4-neon' })
  const ownLow = await agySettingsState(
    { effort: 'low' },
    { row: 'gemini-4-carbon', level: 'medium' }
  )
  expect(await composer(ownLow).pick('gemini-4-neon')).toEqual({ model: 'gemini-4-neon' })
})

it("leaves another agent's held level alone when it picks a model", async () => {
  // The same menus under another agent: only Antigravity's listed levels are a model's whole menu.
  const agy = await agySettingsState({}, { row: 'gemini-4-carbon', level: 'medium' })
  for (const agent of ['antigravity', 'opencode'] as const) {
    const state = { ...agy, record: { ...agy.record, agent } }
    const controller = createStructuredSessionSelectionController(() => {})
    const writer = createStructuredAgentSessionOptionsWriteOwner(() => ({
      controller,
      record: state.record,
      view: state,
      snapshot: structuredAgentSessionOptionSnapshot(state),
      ready: true,
      providerStarting: false,
      existingChat: false,
      isCurrentContext: () => true,
      flush: () => {},
      queues: true,
      revalidate: () => {},
      revalidateOn: 'settled' as const
    }))
    expect(await writer.setOption('effort', 'medium')).toBe(true)
    expect(await writer.setOption('model', 'gemini-3.8-flash')).toBe(true)
    expect(controller.overlay()).toEqual(
      agent === 'opencode'
        ? { model: 'gemini-3.8-flash', effort: 'medium' }
        : // agy rounds the held Medium down to Flash's Low.
          { model: 'gemini-3.8-flash', effort: 'low' }
    )
  }
})

it('holds the pinned level under the picked model before the chat is published', async () => {
  const held: string[] = []
  const state = await agySettingsState({}, { row: 'gemini-4-carbon', level: 'medium' })
  const writer = createStructuredAgentSessionOptionsWriteOwner(() => ({
    controller: createStructuredSessionSelectionController(() => {}),
    record: state.record,
    view: state,
    snapshot: structuredAgentSessionOptionSnapshot(state),
    ready: true,
    providerStarting: false,
    existingChat: false,
    isCurrentContext: () => true,
    hold: (id, encoded, view, unremembered) => {
      held.push(
        `${id}=${encoded} under ${view.record.values.model?.value}${unremembered ? ', unremembered' : ''}`
      )
      return Promise.resolve({ kind: 'accepted', options: { [id]: encoded } } as const)
    },
    flush: () => {},
    revalidate: () => {},
    revalidateOn: 'settled' as const
  }))
  expect(await writer.setOption('model', 'gemini-4-neon')).toBe(true)
  expect(held).toEqual([
    'model=gemini-4-neon under gemini-4-carbon',
    'effort=medium under gemini-4-neon, unremembered'
  ])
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
