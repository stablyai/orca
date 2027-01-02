import { modelMenuOptions } from '../../agent-session/options/view/model-menu-options'
import { listedModelDescribing } from '../../agent-session/options/model-catalog/structured-agent-session-listed-model'
import {
  discoveredModel,
  structuredModelEfforts,
  supportedEffortChoices,
  supportedEffortDefault
} from '../../agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { createClaudeCatalogOptions } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
import type {
  CatalogModel,
  CatalogOption
} from '../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { getAgentSessionOptionLaunchCatalog } from '../../agent-session/options/agent-session-option-catalog'
import { optionCatalogAgent } from '../../agent-session/options/option-catalog-agent'
import { sourceControlActionOptions } from '../../source-control/ai/recipes/source-control-action-options'
import {
  agentPermissionChoices,
  agentPermissionHasTerminalChoice
} from '../permissions/tui-agent-permission-choice'
import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentChoicePatch, AgentDedicatedChoices } from '../choices/agent-launch-choices'
import type { AgentSessionModelOption } from '../../agent-session/options/model-catalog/agent-session-model-option'
import { agentChatPermissionModes } from '../permissions/agent-chat-permission-support'
import type { AgentPickerEntry, AgentPickerModel, AgentPickerSurface } from './agent-launch-picker'
import { classifyAgentModels } from '../../agent-session/options/model-catalog/legacy-agent-models'

type ModelMenuEntry = Pick<AgentPickerEntry, 'agent' | 'catalog'> &
  Partial<
    Pick<
      AgentPickerEntry,
      'defaultSurface' | 'textGeneration' | 'catalogRead' | 'coherentCatalog' | 'ownProviders'
    >
  >

export function agentPickerOptions(
  agent: TuiAgent,
  model: string | undefined,
  surface: AgentPickerSurface
) {
  return sourceControlActionOptions(agent, model ?? '')
    .filter(({ route }) => route === null || route === (surface === 'chat' ? 'chats' : 'terminals'))
    .map(({ option }) => option)
}

export function agentPickerEntryOptions(
  entry: ModelMenuEntry & Pick<AgentPickerEntry, 'terminal'>,
  model: string | undefined,
  surface: AgentPickerSurface
): CatalogOption[] {
  if (entry.textGeneration) {
    const live = agentPickerModels(entry).find((row) => row.id === (model ?? entry.terminal.model))
    return live?.efforts.length
      ? [
          {
            id: 'effort',
            label: 'Reasoning effort',
            category: 'thought_level',
            kind: { type: 'select', choices: live.efforts, defaultValue: live.defaultEffort ?? '' },
            apply: {}
          }
        ]
      : []
  }
  let options = agentPickerOptions(entry.agent, model, surface)
  const rows = agentPickerModels(entry, surface)
  const composer = agentPickerUsesComposerModelMenu(entry, surface)
  const live = composer
    ? model
      ? listedModelDescribing(rows, undefined, model)
      : rows.find((row) => row.isDefault)
    : rows.find((row) => row.id === model || (model === undefined && row.isDefault))
  if (composer && !live && model) {
    return []
  }
  if (entry.catalog.origin === 'unknown' || !live) {
    // Options composed into the model id do nothing until there is a model.
    return options.filter(
      (option) =>
        (option.kind.type !== 'select' || option.kind.choices.length > 0) &&
        (model !== undefined || !option.apply.composedIntoModel)
    )
  }
  if (optionCatalogAgent(entry.agent) === 'claude') {
    options = createClaudeCatalogOptions({
      effortLevelIds: live.efforts.map((choice) => choice.value),
      supportsFastMode:
        live.supportsFastMode === true && entry.catalog.fastModeSupport?.supported !== false
    })
  }
  if (surface === 'chat' || entry.agent === 'codex') {
    const dynamic = discoveredModel(
      live,
      entry.catalog.fastModeSupport?.supported !== false,
      entry.agent
    ).options
    if (entry.agent === 'codex') {
      options = options.filter((option) => option.id !== 'serviceTier' && option.id !== 'fastMode')
    }
    for (const option of dynamic) {
      if (!options.some((existing) => existing.id === option.id)) {
        const mapping = getAgentSessionOptionLaunchCatalog(entry.agent)?.unknownModelOptions?.find(
          (seed) => seed.id === option.id
        )
        options.push(mapping ? { ...option, apply: mapping.apply } : option)
      }
    }
  }
  return options.flatMap((option) => {
    if (option.id === 'fastMode' && live.supportsFastMode !== undefined) {
      return live.supportsFastMode
        ? [
            {
              ...option,
              kind: { type: 'boolean' as const, defaultValue: live.defaultFastMode === true }
            }
          ]
        : []
    }
    if (option.id !== 'effort') {
      return [option]
    }
    const levels = supportedEffortChoices(
      entry.agent,
      live.id,
      surface === 'chat' ? structuredModelEfforts(live) : live.efforts
    )
    if (!levels.length) {
      return !composer && live.effortsKnown === false ? [option] : []
    }
    return [
      {
        ...option,
        kind: {
          type: 'select' as const,
          choices: levels,
          defaultValue:
            supportedEffortDefault(entry.agent, live.id, levels, live.defaultEffort) ?? ''
        }
      }
    ]
  })
}

export function agentPickerPermissions(agent: TuiAgent, surface: AgentPickerSurface) {
  const chatModes = agentChatPermissionModes(agent)?.modes
  return agentPermissionChoices(agent).filter((choice) =>
    surface === 'chat'
      ? choice === 'own' || !chatModes || chatModes.some((mode) => mode === choice)
      : agentPermissionHasTerminalChoice(agent, choice)
  )
}

export function agentPickerModelMenu(
  entry: ModelMenuEntry,
  surface: AgentPickerSurface = entry.defaultSurface ?? 'terminal',
  saved?: Readonly<Record<string, string>>
) {
  return modelMenuOptions(entry.catalog, {
    agent: entry.agent,
    surface: entry.textGeneration ? 'textGeneration' : surface,
    seed: getAgentSessionOptionLaunchCatalog(entry.agent) ?? { models: [], modelApply: {} },
    pending: entry.catalogRead === 'pending',
    coherentCatalog: entry.coherentCatalog,
    newLaunch: true,
    seedsModel: true,
    ownProviders: entry.ownProviders,
    saved
  })
}

export function agentPickerModels(
  entry: ModelMenuEntry,
  surface: AgentPickerSurface = entry.defaultSurface ?? 'terminal'
): AgentPickerModel[] {
  if (!agentPickerUsesComposerModelMenu(entry, surface)) {
    if (entry.catalog.origin !== 'unknown') {
      return withLegacyModels(entry.agent, entry.catalog.models)
    }
    return withLegacyModels(
      entry.agent,
      (getAgentSessionOptionLaunchCatalog(entry.agent)?.models ?? []).map(
        agentPickerModelFromCatalogModel
      )
    )
  }
  return withLegacyModels(entry.agent, agentPickerModelMenu(entry, surface).rows)
}

/** Terminal discovery is a separate change; these menus keep their existing catalog policy. */
export function agentPickerUsesComposerModelMenu(
  entry: ModelMenuEntry,
  surface: AgentPickerSurface
) {
  return !entry.textGeneration && !(entry.agent === 'antigravity' && surface === 'terminal')
}

export function agentPickerModelFromCatalogModel(model: CatalogModel): AgentPickerModel {
  return {
    id: model.id,
    label: model.label,
    description: model.description,
    isDefault: model.isDefault === true,
    efforts: model.options.flatMap((option) =>
      option.id === 'effort' && option.kind.type === 'select' ? option.kind.choices : []
    )
  }
}

function withLegacyModels(agent: TuiAgent, models: AgentPickerModel[]): AgentPickerModel[] {
  const { legacy, hidden } = classifyAgentModels(agent, models)
  return models.map((model) => {
    const efforts = supportedEffortChoices(agent, model.id, model.efforts)
    const defaultEffort = supportedEffortDefault(agent, model.id, efforts, model.defaultEffort)
    const normalized =
      efforts.length !== model.efforts.length || defaultEffort !== model.defaultEffort
        ? {
            ...model,
            efforts,
            ...(defaultEffort !== undefined ? { defaultEffort } : { defaultEffort: undefined })
          }
        : model
    return hidden.has(model.id)
      ? { ...normalized, hidden: true }
      : legacy.has(model.id)
        ? { ...normalized, isLegacy: true }
        : normalized
  })
}

// A composed CLI id (Cursor's) names every part, so picking one records the others as shown.
export function withComposedParts(
  listed: AgentSessionModelOption | undefined,
  current: AgentDedicatedChoices,
  modelOptions: readonly CatalogOption[],
  patch: AgentChoicePatch
): AgentChoicePatch {
  const composed = modelOptions.filter((option) => option.apply.composedIntoModel)
  if (!listed || !composed.some((option) => typeof patch.options?.[option.id] === 'string')) {
    return patch
  }
  const shown: Record<string, string | undefined> = {
    effort: current.options?.effort ?? listed.defaultEffort,
    fastMode:
      current.options?.fastMode ??
      (listed.supportsFastMode ? String(listed.defaultFastMode === true) : undefined)
  }
  const parts = composed.flatMap((option) => {
    const value = shown[option.id]
    return patch.options?.[option.id] === undefined && value !== undefined
      ? [[option.id, value]]
      : []
  })
  return { ...patch, options: { ...Object.fromEntries(parts), ...patch.options } }
}
