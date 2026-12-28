import {
  TEXT_ACTION_DEFAULT_MODEL,
  textActionArgumentsOwnModel
} from '../../../../shared/agent-launch/picker/agent-launch-picker-text-action'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '../../../../shared/agent-session/options/agent-session-option-catalog'
import { optionCatalogAgent } from '../../../../shared/agent-session/options/option-catalog-agent'
import { claudeListedModelLabel } from '../../../../shared/agent-session/options/model-catalog/claude-model-list-probe'
import { readHostModelCatalogSnapshot } from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { agentPickerArgumentsKnown } from '../../../../shared/agent-launch/picker/agent-launch-picker-authority'
import { agentPickerPanelArguments } from '../../../../shared/agent-launch/picker/agent-launch-picker-arguments'
import {
  isFastServiceTier,
  structuredModelEfforts
} from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import { effortSliderLevels } from '../native-chat/session/options/controls/native-chat-effort-levels'
import { nativeChatSessionChoiceShortLabel } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sayNativeChatSessionOptionTranslated as say } from '../native-chat/session/options/controls/native-chat-session-option-labels-text'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { usesModelSpecificAcpEfforts } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { demandAgentPickerModelEfforts } from './agent-launch-picker-acquisition'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  agentPickerEntryOptions,
  agentPickerModels
} from '../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import { isReadOnlySessionOptionValue } from '#shared/native-chat/input/native-chat-session-options'
import type { AgentDedicatedChoices } from '../../../../shared/agent-launch/choices/agent-launch-choices'
import {
  agentPickerEffectiveChoices,
  type AgentPickerDraft,
  type AgentPickerEntry,
  type AgentPickerModel
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { createListenerSet } from '../../../../shared/collections/listener-set'
import {
  agentLaunchSetupCatalogState,
  agentLaunchSetupOptionRows
} from './agent-launch-setup-option-rows'

/** What the setup pane shows for one agent's draft: its models, current model and option rows. */
/** The panel's setup state, kept across renders that change none of its inputs: typing a search re-renders the panel, and a wide catalog is costly to project. */
export function useAgentLaunchSetupState(
  ...args: Parameters<typeof agentLaunchSetupState>
): ReturnType<typeof agentLaunchSetupState> {
  const [entry, draft, disabled, effortDefault] = args
  // Its labels are translated, so a language change refreshes it too.
  const language = useUiLanguageRevision()
  return useMemo(
    () => ({ language, state: agentLaunchSetupState(entry, draft, disabled, effortDefault) }),
    [language, entry, draft, disabled, effortDefault]
  ).state
}

function awaitsModelEfforts(
  entry: Pick<AgentPickerEntry, 'ownerKey' | 'agent' | 'catalog'>,
  model: string | undefined
): boolean {
  return Boolean(
    entry.ownerKey &&
    model &&
    usesModelSpecificAcpEfforts(entry.agent) &&
    entry.catalog.origin !== 'unknown' &&
    entry.catalog.models.some((row) => row.id === model && row.effortsKnown === false)
  )
}

/** Demands per-model effort discovery when a picker selects a model whose efforts are unknown. */
export function useDemandSetupModelEfforts(
  entry: Pick<AgentPickerEntry, 'ownerKey' | 'agent' | 'catalog'>,
  model: string | undefined
): void {
  const needs = awaitsModelEfforts(entry, model)
  useEffect(() => {
    if (needs && entry.ownerKey && model) {
      demandAgentPickerModelEfforts(entry.ownerKey, entry.agent, model)
    }
  }, [needs, entry.ownerKey, entry.agent, entry.catalog, model])
}

export function agentLaunchSetupState(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  disabled?: boolean,
  effortDefault?: boolean
) {
  const argumentsKnown = agentPickerArgumentsKnown(entry, draft)
  const effective = agentPickerEffectiveChoices(entry, draft)
  const argumentsView = agentPickerPanelArguments(entry, draft)
  const models = agentPickerModels(entry, draft.surface)
  const defaultsPending =
    draft.surface === 'chat' ? entry.structuredDefaultsPending : entry.defaultsPending
  const seed = getAgentSessionOptionLaunchCatalog(entry.agent)
  const listedDefaultKnown =
    !(draft.surface === 'chat' && entry.structuredDefaultsUnread) &&
    entry.catalog.origin !== 'unknown' &&
    (entry.catalog.listingNamesConfiguredModel ?? seed?.hostListingNamesConfiguredModel === true)
  const currentModel =
    argumentsView.choices.model ??
    effective.model ??
    (!draft.delegated?.includes('model') && !defaultsPending && listedDefaultKnown
      ? models.find((model) => model.isDefault)?.id
      : undefined)
  // Settled with nothing chosen still lets the user pick; nothing is checked and the agent keeps its own default.
  const catalog = agentLaunchSetupCatalogState(entry, models, currentModel, draft.surface)
  const options = agentPickerEntryOptions(entry, currentModel, draft.surface)
  return {
    argumentsView,
    models,
    currentModel,
    ...catalog,
    modelInArguments: textActionArgumentsOwnModel(entry, draft),
    modelDisabled: Boolean(disabled || defaultsPending || catalog.catalogPending),
    optionRows: agentLaunchSetupOptionRows({
      options,
      models,
      entry,
      draft,
      currentModel,
      argumentsView,
      defaultsPending,
      disabled,
      argumentsKnown,
      effortDefault
    })
  }
}

/** Whether the setup beside a picked model has, or may still get, anything to change. */
export function agentLaunchSetupEditable(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  disabled?: boolean
): boolean {
  if (entry.surfaces.length > 1) {
    return !disabled
  }
  const { currentModel, optionRows, catalogPending } = agentLaunchSetupState(
    entry,
    draft,
    disabled,
    false
  )
  return (
    catalogPending ||
    entry.catalogRead === 'pending' ||
    awaitsModelEfforts(entry, currentModel) ||
    optionRows.some(
      (row) =>
        row.settable &&
        !isReadOnlySessionOptionValue(row) &&
        (row.kind.type === 'boolean' || row.kind.choices.length > 1)
    )
  )
}

/** Effective choices plus the checked model and known option values the setup pane shows. */
export function agentLaunchSetupShownChoices(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft
): AgentDedicatedChoices {
  const effective = agentPickerEffectiveChoices(entry, draft)
  const state = agentLaunchSetupState(entry, draft)
  const options: Record<string, string> = { ...effective.options }
  for (const row of state.optionRows) {
    if (row.valueSource === 'unknown') {
      continue
    }
    const value =
      row.kind.type === 'boolean' ? String(row.kind.currentValue) : row.kind.currentValue
    if (value !== undefined && value !== 'arguments' && value !== TEXT_ACTION_DEFAULT_MODEL) {
      options[row.id] = value
    }
  }
  return {
    ...effective,
    ...(state.currentModel !== undefined && state.currentModel !== TEXT_ACTION_DEFAULT_MODEL
      ? { model: state.currentModel }
      : {}),
    ...(Object.keys(options).length > 0 ? { options } : {})
  }
}

// Why: a closed picker reads no listings, so its trigger names the model the user last picked from
// one (a live-only Codex model, say) by the row that pick came from. Only picks write here, keyed
// by agent, host and model, so no other surface's listing can replace a name.
const PICKED_MODELS_KEPT = 32
const pickedModels = new Map<string, AgentPickerModel>()
const pickedModelListeners = createListenerSet()
const pickedModelKey = (agent: string, executionHostId: string | undefined, modelId: string) =>
  `${agent}\u0000${executionHostId ?? ''}\u0000${modelId}`

export function rememberPickedAgentModel(entry: AgentPickerEntry, draft: AgentPickerDraft): void {
  const modelId = draft.choices.model
  const listed = modelId
    ? agentPickerModels(entry, draft.surface).find((model) => model.id === modelId)
    : undefined
  if (!modelId || !listed || entry.catalog.origin === 'unknown') {
    return
  }
  const key = pickedModelKey(entry.agent, entry.rows[0]?.executionHostId, modelId)
  const kept = pickedModels.get(key)
  const unchanged = kept !== undefined && JSON.stringify(kept) === JSON.stringify(listed)
  // Kept rows stay the same object while unchanged, so their readers do not re-render.
  pickedModels.delete(key)
  pickedModels.set(key, unchanged ? kept : listed)
  if (pickedModels.size > PICKED_MODELS_KEPT) {
    pickedModels.delete(pickedModels.keys().next().value!)
  }
  if (!unchanged) {
    pickedModelListeners.notify()
  }
}

/** The row the user last picked for this agent, host and model; only its own pick re-renders a reader. */
export function usePickedAgentModel(
  agent: string | undefined,
  executionHostId: string | undefined,
  modelId: string | undefined
): AgentPickerModel | undefined {
  const key = agent && modelId ? pickedModelKey(agent, executionHostId, modelId) : undefined
  return useSyncExternalStore(pickedModelListeners.subscribe, () =>
    key ? pickedModels.get(key) : undefined
  )
}

/** The model, level and speed a launch with this draft uses. */
export function agentLaunchSetupSummary(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  /** The row the user picked this model from, for an entry whose own listing lacks it. */
  picked?: AgentPickerModel,
  defaultModelLabel?: string,
  /** Leave out listed defaults: the launch folder's own agent settings can override them. */
  chosenOnly?: boolean
): string[] {
  const modelId = draft.choices.model
  const listed =
    entry.catalog.origin !== 'unknown' && entry.catalog.models.some((model) => model.id === modelId)
  const state = agentLaunchSetupState(
    picked && !listed
      ? {
          ...entry,
          catalog: {
            origin: 'probe',
            fetchedAt: 0,
            models: [...(entry.catalog.origin === 'unknown' ? [] : entry.catalog.models), picked]
          }
        }
      : entry,
    draft
  )
  const { model, level, speedLabel } = agentLaunchSetupSummaryParts(
    entry,
    state,
    defaultModelLabel,
    chosenOnly
  )
  return [model, level, speedLabel].filter((part): part is string => Boolean(part))
}

export function agentLaunchSetupSummaryParts(
  entry: AgentPickerEntry,
  state: ReturnType<typeof agentLaunchSetupState>,
  defaultModelLabel?: string,
  chosenOnly?: boolean
): { model?: string; level?: string; fast: boolean; speedLabel?: string } {
  const { choices } = state.argumentsView
  const chose = (id: string): boolean => !chosenOnly || choices.options?.[id] !== undefined
  const model = state.modelInArguments
    ? undefined
    : !state.currentModel || (chosenOnly && !choices.model)
      ? defaultModelLabel
      : state.currentModel === TEXT_ACTION_DEFAULT_MODEL
        ? entry.textGeneration?.defaultLabel
        : (state.models.find((candidate) => candidate.id === state.currentModel)?.label ??
          agentLaunchModelLabel(entry, state.currentModel))
  const level = state.optionRows.find(
    (row) => row.category === 'thought_level' && row.kind.type === 'select'
  )
  const levelKind = level?.kind.type === 'select' ? level.kind : undefined
  const levelChoice = levelKind?.choices.find((choice) => choice.value === levelKind.currentValue)
  const speedRow = state.optionRows.find((row) => row.id === 'fastMode' || row.id === 'serviceTier')
  const speed = speedRow && chose(speedRow.id) ? speedRow.kind : undefined
  const tier =
    speed?.type === 'select'
      ? speed.choices.find((choice) => choice.value === speed.currentValue)
      : undefined
  const fast =
    speed?.type === 'boolean' ? speed.currentValue : Boolean(tier && isFastServiceTier(tier))
  const speedLabel = fast
    ? say('fast')
    : tier && tier.value !== 'default' && tier.value !== 'arguments'
      ? nativeChatSessionChoiceShortLabel(tier, say, 'serviceTier')
      : undefined
  return {
    model,
    level:
      levelChoice &&
      level &&
      chose(level.id) &&
      levelChoice.value !== 'arguments' &&
      levelChoice.value !== TEXT_ACTION_DEFAULT_MODEL
        ? nativeChatSessionChoiceShortLabel(levelChoice, say, level.id)
        : undefined,
    fast: Boolean(fast),
    speedLabel
  }
}

/** The host's cached listing, readable before a picker's own read answers. */
function cachedModelCatalog(entry: AgentPickerEntry): AgentSessionModelCatalogResult | undefined {
  const target = structuredAgentSessionTargetForHost(entry.rows[0]?.executionHostId ?? 'local')
  return target
    ? readHostModelCatalogSnapshot(target, optionCatalogAgent(entry.agent), {
        newLaunch: true,
        seedsModel: true,
        ...(entry.worktreeId ? { worktree: toRuntimeWorktreeSelector(entry.worktreeId) } : {})
      })
    : undefined
}

/** How many effort levels the agent's longest model lists; 0 when no listing is known. */
export function agentLongestLevelCount(entry: AgentPickerEntry): number {
  const { origin } = entry.catalog
  // Before its listing arrives a chat knows only the running model's levels; the cached listing
  // keeps the dots from moving when it does.
  const cached =
    origin === 'unknown' || origin === 'live-session' ? cachedModelCatalog(entry) : null
  return Math.max(
    0,
    ...[entry.catalog, cached].flatMap((catalog) =>
      !catalog || catalog.origin === 'unknown'
        ? []
        : catalog.models.map(
            (model) => effortSliderLevels(structuredModelEfforts(model)).stops.length
          )
    )
  )
}

/** A model's name without its host's listing loaded: the cached listing, the release's catalog, then the id. */
function agentLaunchModelLabel(entry: AgentPickerEntry, modelId: string): string {
  const catalogAgent = optionCatalogAgent(entry.agent)
  const cached = cachedModelCatalog(entry)
  const listed =
    cached && cached.origin !== 'unknown'
      ? cached.models.find((candidate) => candidate.id === modelId)?.label
      : undefined
  const seed = getAgentSessionOptionLaunchCatalog(entry.agent)
  return (
    listed ??
    (seed ? findCatalogModel(seed, modelId)?.label : undefined) ??
    // Claude's listing names a row by the model id it runs; reuse that naming.
    (catalogAgent === 'claude' ? claudeListedModelLabel(modelId) : modelId)
  )
}
