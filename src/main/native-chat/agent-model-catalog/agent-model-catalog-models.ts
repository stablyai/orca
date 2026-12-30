import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { qoderCnModelKey } from '#shared/agent-session/options/model-catalog/qoder-cn-model-key'
import { structuredModelEfforts } from '../../../shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import type {
  AgentModelCatalogListing,
  AgentModelCatalogRelisting,
  AgentModelCatalogConfiguredDefault,
  AgentModelCatalogConfiguredChoice
} from './agent-model-catalog-entry'

/** The listing whose model IDs are the newest evidence of what the agent offers. */
export function newestModelList(
  discovered: AgentModelCatalogListing | null,
  live: AgentModelCatalogListing | null
): AgentModelCatalogListing | null {
  const listedAt = (listing: AgentModelCatalogListing) => listing.listedAt ?? listing.at
  return live && (!discovered || listedAt(live) >= listedAt(discovered)) ? live : discovered
}

export function sameListedModels(
  models: readonly AgentSessionModelOption[],
  others: readonly AgentSessionModelOption[]
): boolean {
  return (
    models.length === others.length && models.every((model, index) => model.id === others[index].id)
  )
}

/** Relisting brings newer menus, not newer evidence of which models exist. */
export function relistedLiveListing(
  listing: AgentModelCatalogListing,
  live: AgentModelCatalogListing | null,
  relisted: AgentModelCatalogRelisting | undefined
): AgentModelCatalogListing {
  if (
    !live ||
    !relisted ||
    (relisted === 'reattached' && !sameListedModels(listing.models, live.models))
  ) {
    return listing
  }
  const reported = new Map(listing.models.map((model) => [model.id, model]))
  return {
    ...listing,
    models: live.models.map((model) => reported.get(model.id) ?? model),
    listedAt: live.listedAt ?? live.at
  }
}

// Read each listing at most once, preserving the first match even if a CLI repeats an ID.
function lookupListedModel(listing: AgentModelCatalogListing | null) {
  const seen = new Map<string, AgentSessionModelOption>()
  let cursor = 0
  return (id: string) => {
    const known = seen.get(id)
    if (known || !listing) {
      return known
    }
    while (cursor < listing.models.length) {
      const model = listing.models[cursor++]
      if (!seen.has(model.id)) {
        seen.set(model.id, model)
      }
      if (model.id === id) {
        return model
      }
    }
    return undefined
  }
}

/** Gives each model Qoder CN's command lists by name the key its chats list it under. */
export function withQoderCnChatKeys(
  discovered: AgentModelCatalogListing,
  live: AgentModelCatalogListing
): AgentModelCatalogListing {
  const listedIds = new Set(discovered.models.map(({ id }) => id))
  const chatIds = new Set(live.models.map(({ id }) => id))
  return {
    ...discovered,
    models: discovered.models.map((row) => {
      const key = chatIds.has(row.id) ? null : qoderCnModelKey(row.id, live.models)
      return key && !listedIds.has(key) ? { ...row, id: key } : row
    })
  }
}

/** Newer listings own menus; configured facts then discovery/live determine defaults. */
export function mergedAgentModelCatalogModels(
  discovered: AgentModelCatalogListing | null,
  live: AgentModelCatalogListing | null,
  configured: AgentModelCatalogConfiguredDefault | null,
  modelSpecificEfforts = false
): AgentSessionModelOption[] {
  const liveIsNewer = live !== null && (discovered === null || live.at >= discovered.at)
  const membership = newestModelList(discovered, live)
  const findListed = lookupListedModel(discovered)
  const findReported = lookupListedModel(live)
  return (membership?.models ?? []).map((member) => {
    const listed = findListed(member.id)
    const reported = findReported(member.id)
    const [newerModel, olderModel] = liveIsNewer ? [reported, listed] : [listed, reported]
    const model = newerModel ?? member
    const olderEfforts = olderModel?.efforts ?? []
    const runsConfigured =
      configured?.modelId === model.id || configured?.sameModelIds?.includes(model.id) === true
    const configuredEffort = runsConfigured ? configured?.effort : undefined
    const offersConfigured = (menu: AgentSessionModelOption['efforts']): boolean =>
      menu.some((choice) => choice.value === configuredEffort)
    // Coarser probe menus must not discard a chat-confirmed effort unless a newer chat menu does.
    const keepsChatMenu =
      !liveIsNewer && !offersConfigured(model.efforts) && offersConfigured(olderEfforts)
    // Chat-only levels belong to the menu they came with.
    const {
      efforts: keptEfforts,
      effortsKnown,
      chatEfforts,
      ultracodeAtAnyLevel
    } = modelSpecificEfforts
      ? model.effortsKnown === false && olderModel
        ? olderModel
        : model
      : olderModel && model.effortsKnown !== olderModel.effortsKnown
        ? model.effortsKnown === false
          ? olderModel
          : model
        : structuredModelEfforts(model).length > 0 && !keepsChatMenu
          ? model
          : (olderModel ?? model)
    // An unobserved per-model menu is another model's; older builds saved such copies.
    const efforts = modelSpecificEfforts && effortsKnown === false ? [] : keptEfforts
    const defaultEffort = [configuredEffort, listed?.defaultEffort, reported?.defaultEffort].find(
      (effort) => effort !== undefined && efforts.some((choice) => choice.value === effort)
    )
    const observation = [model, olderModel].find(
      (row) => row?.declaredDefaultEffort !== undefined
    )?.declaredDefaultEffort
    const {
      defaultEffort: _own,
      declaredDefaultEffort: _declaration,
      effortsKnown: _known,
      chatEfforts: _newerChatEfforts,
      ultracodeAtAnyLevel: _newerUltracode,
      ...rest
    } = model
    return {
      ...rest,
      // A running chat's rows cannot say this; only the listing knows the CLI.
      ...(listed?.terminalIgnoresEffort ? { terminalIgnoresEffort: true as const } : {}),
      ...(chatEfforts && efforts === keptEfforts
        ? { chatEfforts, ...(ultracodeAtAnyLevel ? { ultracodeAtAnyLevel } : {}) }
        : {}),
      // Efforts stay unknown only when neither listing knows this model's menu.
      ...(effortsKnown === false ? { effortsKnown } : {}),
      // Without discovery/configuration, live flags are the only available default evidence.
      isDefault: configured
        ? model.id === configured.modelId
        : discovered
          ? listed?.isDefault === true
          : model.isDefault,
      efforts,
      ...(defaultEffort ? { defaultEffort } : {}),
      // A live menu reports Fast only for its current model; keep what the listing knew.
      ...(model.supportsFastMode === undefined && olderModel?.supportsFastMode !== undefined
        ? { supportsFastMode: olderModel.supportsFastMode }
        : {}),
      ...(model.defaultFastMode === undefined && olderModel?.defaultFastMode !== undefined
        ? { defaultFastMode: olderModel.defaultFastMode }
        : {}),
      ...(model.contextWindows === undefined && olderModel?.contextWindows !== undefined
        ? { contextWindows: olderModel.contextWindows }
        : {}),
      ...(model.defaultContextWindow === undefined && olderModel?.defaultContextWindow !== undefined
        ? { defaultContextWindow: olderModel.defaultContextWindow }
        : {}),
      ...(observation !== undefined
        ? {
            declaredDefaultEffort:
              observation !== null && efforts.some((choice) => choice.value === observation)
                ? observation
                : null
          }
        : {})
    }
  })
}

export function withoutDefaultModelFlags(
  model: AgentSessionModelOption,
  agent?: string
): AgentSessionModelOption {
  if (agent !== 'codex') {
    return { ...model, isDefault: false }
  }
  const { defaultFastMode: _fast, ...rest } = model
  return { ...rest, isDefault: false }
}

/** Only a fresh validated configured observation supplies declaration evidence. */
export function configuredDeclarationModels(
  models: AgentSessionModelOption[],
  choice: AgentModelCatalogConfiguredChoice | null | undefined
): AgentSessionModelOption[] {
  if (typeof choice?.effort !== 'string') {
    return models
  }
  let changed = false
  const observed = models.map((row) => {
    if (
      row.id !== choice.modelId &&
      row.resolvedModel !== choice.modelId &&
      !choice.sameModelIds?.includes(row.id)
    ) {
      return row
    }
    const declaredDefaultEffort =
      row.effortsKnown !== false && row.efforts.some((effort) => effort.value === choice.effort)
        ? choice.effort
        : null
    if (row.declaredDefaultEffort === declaredDefaultEffort) {
      return row
    }
    changed = true
    return { ...row, declaredDefaultEffort }
  })
  return changed ? observed : models
}
