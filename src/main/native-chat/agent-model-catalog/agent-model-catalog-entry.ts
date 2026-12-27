import {
  configuredDeclarationModels,
  mergedAgentModelCatalogModels,
  relistedLiveListing,
  withoutDefaultModelFlags,
  withQoderCnChatKeys
} from './agent-model-catalog-models'
import {
  configuredCatalogChoice,
  configuredDefaultFacts,
  type AgentModelCatalogConfiguredChoice,
  type AgentModelCatalogConfiguredDefault
} from './agent-model-catalog-configured-row'
export {
  unpickedSessionConfiguredChoice,
  type AgentModelCatalogConfiguredChoice,
  type AgentModelCatalogConfiguredDefault
} from './agent-model-catalog-configured-row'
import { withSeenRows, type SeenAgentModelRows } from './agent-model-catalog-seen-rows'
import * as modelCatalogOwnership from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { fillUnknownModelEfforts } from '../../../shared/agent-session/options/model-catalog/agent-session-model-efforts'
import type {
  AgentModelListingProof,
  PublishedAgentModels
} from '../../claude/model-catalog/claude-published-models'
import type { AgentSessionUnavailable } from '../../../shared/agent-session/failures/agent-session-availability'
import type {
  AgentSessionFastModeSupport,
  AgentSessionModelCatalogResult
} from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'

/** Discovery owns configured defaults/freshness; live listings supply membership and effort menus. */
export type AgentModelCatalogSource = 'discovery' | 'live'

/** A process listing models again: the IDs it last listed, or whatever it holds after a reattach. */
export type AgentModelCatalogRelisting = 'same-models' | 'reattached'

export type AgentModelCatalogSuccess = {
  models: AgentSessionModelOption[]
  /** Transient probe progress; unvisited demands remain eligible for the next batch. */
  attemptedModels?: readonly string[]
  fastModeSupport?: AgentSessionFastModeSupport
  origin: 'live-session' | 'probe'
  complete?: boolean
  accountKnown?: boolean
  canPersistVerification?: false
  /** The CLI listed fallback models before its providers were available. Retry after backoff. */
  offlineFallback?: true
  configured?: { model?: string; effort?: string; serviceTier?: string }
  proof?: AgentModelListingProof
  /** Launch-injected rows require independent account-catalog membership. */
  launchOnlyModelId?: string
  relisted?: AgentModelCatalogRelisting
  listsEveryModel?: true
  /** Successful model listings can still report that chats cannot start. */
  unavailable?: AgentSessionUnavailable
}

export type AgentModelCatalogListing = {
  models: AgentSessionModelOption[]
  fastModeSupport?: AgentSessionFastModeSupport
  origin: 'live-session' | 'probe'
  at: number
  /** When its model IDs were news, if before `at`. */
  listedAt?: number
  /** Discovery left out no model a chat in its folder can offer, so a chat's repeats add none. */
  listsEveryModel?: true
  complete?: boolean
}

// Keep wire types independent of the store's Node-only persistence.
export type AgentModelCatalogLiveListing = {
  models: AgentSessionModelOption[]
  fastModeSupport?: AgentSessionFastModeSupport
  /** Launch-injected rows require independent account-catalog membership. */
  launchOnlyModelId?: string
  relisted?: AgentModelCatalogRelisting
  /** null invalidates a stale default; absent means the session cannot resolve one. */
  configuredDefault?: AgentModelCatalogConfiguredChoice | null
}

export function withLiveCatalogListing<
  T extends Pick<AgentModelCatalogLiveListing, 'models' | 'fastModeSupport'>
>(
  options: T,
  configuredDefault?: AgentModelCatalogConfiguredChoice | null
): T & { catalogListing: AgentModelCatalogLiveListing } {
  return {
    ...options,
    catalogListing: {
      models: options.models,
      ...(options.fastModeSupport ? { fastModeSupport: options.fastModeSupport } : {}),
      ...(configuredDefault !== undefined ? { configuredDefault } : {})
    }
  }
}

export type AgentModelCatalogEntry = {
  agent: string
  fingerprint: string
  discovered: AgentModelCatalogListing | null
  live: AgentModelCatalogListing | null
  configured: AgentModelCatalogConfiguredDefault | null
  models: AgentSessionModelOption[]
  fastModeSupport?: AgentSessionFastModeSupport
  origin: 'live-session' | 'probe'
  fetchedAt: number
  /** Launch/config stamp observed when this entry's discovery ran. */
  inputStamp?: string
  verifiedAt?: number
  /** A slow startup can retry on demand, then once across app restarts. */
  startupFallback?: { retryAt?: number; restarted?: true }
  /** True when the last discovery reported the account/CLI unavailable despite listing models. */
  unavailable?: true
  /** From the last discovery that read the account; never copied to another scope. */
  proof?: AgentModelListingProof
  /** In memory only: rows listed in this process that the listings may lack. */
  seen?: SeenAgentModelRows
}

export function agentModelCatalogResultFromEntry(
  entry: AgentModelCatalogEntry,
  namesDefault: boolean,
  listingNamesConfiguredModel: boolean,
  useConfigured = true,
  withPublished?: (rows: AgentSessionModelOption[]) => PublishedAgentModels
): Exclude<AgentSessionModelCatalogResult, { origin: 'unknown' }> {
  const rows = useConfigured ? entry.models : (entry.discovered?.models ?? entry.models)
  const { models, versionFloors }: PublishedAgentModels = withPublished?.(rows) ?? { models: rows }
  return {
    origin: entry.origin,
    models: models.map((m) => (namesDefault ? { ...m } : withoutDefaultModelFlags(m, entry.agent))),
    ...(entry.fastModeSupport ? { fastModeSupport: entry.fastModeSupport } : {}),
    ...(versionFloors ? { versionFloors } : {}),
    fetchedAt: entry.fetchedAt,
    listingNamesConfiguredModel:
      namesDefault && (listingNamesConfiguredModel || (useConfigured && entry.configured !== null))
  }
}

export function agentModelCatalogEntry(
  agent: string,
  fingerprint: string,
  discovered: AgentModelCatalogListing | null,
  live: AgentModelCatalogListing | null,
  configured: AgentModelCatalogConfiguredDefault | null,
  inputStamp?: string,
  unavailable?: true,
  verifiedAt?: number
): AgentModelCatalogEntry | null {
  const newer = live && (!discovered || live.at >= discovered.at) ? live : discovered
  if (!newer) {
    return null
  }
  const older = newer === live ? discovered : live
  const fastModeSupport = newer.fastModeSupport ?? older?.fastModeSupport
  return {
    agent,
    fingerprint,
    discovered,
    live,
    configured,
    models: mergedAgentModelCatalogModels(
      agent === 'qoder-cn' && discovered && live
        ? withQoderCnChatKeys(discovered, live)
        : discovered,
      live,
      configured,
      modelCatalogOwnership.usesModelSpecificAcpEfforts(agent)
    ).map((model) =>
      modelCatalogOwnership.independentAgentModelCatalog(agent) && discovered?.complete !== true
        ? withoutDefaultModelFlags(model, agent)
        : model
    ),
    ...(fastModeSupport ? { fastModeSupport } : {}),
    origin: newer.origin,
    fetchedAt: newer.at,
    ...(inputStamp !== undefined ? { inputStamp } : {}),
    ...(verifiedAt !== undefined ? { verifiedAt } : {}),
    ...(unavailable ? { unavailable } : {})
  }
}

export function agentModelCatalogEntryWithSuccess(
  previous: AgentModelCatalogEntry | undefined,
  identity: { agent: string; fingerprint: string },
  success: AgentModelCatalogSuccess,
  source: AgentModelCatalogSource,
  at: number,
  accountKnown = true
): AgentModelCatalogEntry | null {
  const unavailable =
    source === 'discovery'
      ? success.unavailable
        ? true
        : accountKnown
          ? undefined
          : previous?.unavailable
      : previous?.unavailable
  const proof = source === 'discovery' && accountKnown ? success.proof : previous?.proof
  const entry = buildEntryWithSuccess(previous, identity, success, source, at)
  if (!entry) {
    return null
  }
  if (entry === previous) {
    if (
      (previous.unavailable ?? undefined) === unavailable &&
      JSON.stringify(previous.proof) === JSON.stringify(proof)
    ) {
      return previous
    }
    const { unavailable: _previousUnavailable, ...rest } = previous
    return { ...rest, ...(unavailable ? { unavailable } : {}), proof }
  }
  return {
    ...entry,
    ...(unavailable ? { unavailable } : {}),
    proof
  }
}

/** A signed-out probe misses what a login adds; Claude's can still name a newer model, and only a
 *  stamp shows its saved list came from a signed-in check. */
function addsNoModel(saved: AgentModelCatalogEntry, { models }: AgentModelCatalogSuccess) {
  const ids = saved.inputStamp && new Set(saved.discovered?.models.map(({ id }) => id))
  return !!ids && models.every(({ id }) => ids.has(id))
}

function priorModelEfforts(previous: AgentModelCatalogEntry | undefined) {
  // A provider can list a model before its menu. Keep only previously confirmed menus.
  if (previous?.startupFallback) {
    return previous.verifiedAt === undefined ? [] : (previous.discovered?.models ?? [])
  }
  if (previous?.agent === 'dsh' && previous.inputStamp && previous.verifiedAt === undefined) {
    return []
  }
  return previous?.models ?? []
}

function buildEntryWithSuccess(
  previous: AgentModelCatalogEntry | undefined,
  identity: { agent: string; fingerprint: string },
  success: AgentModelCatalogSuccess,
  source: AgentModelCatalogSource,
  at: number
): AgentModelCatalogEntry | null {
  if (modelCatalogOwnership.independentAgentModelCatalog(identity.agent)) {
    if (source !== 'discovery' || success.models.length === 0) {
      return null
    }
    if (
      previous?.discovered?.complete === true &&
      (success.complete !== true ||
        (success.unavailable && (identity.agent !== 'claude' || addsNoModel(previous, success))))
    ) {
      return previous
    }
    const choice = configuredCatalogChoice(
      success.models,
      success.complete === true ? success.configured?.model : undefined
    )
    return agentModelCatalogEntry(
      identity.agent,
      identity.fingerprint,
      {
        models: configuredDeclarationModels(
          success.models.map((row) => ({ ...row })),
          choice ? { ...choice, effort: success.configured?.effort } : undefined
        ),
        origin: success.origin,
        at,
        complete: success.complete === true,
        ...(success.fastModeSupport ? { fastModeSupport: success.fastModeSupport } : {})
      },
      null,
      choice
        ? {
            ...choice,
            at,
            ...(success.configured?.effort ? { effort: success.configured.effort } : {})
          }
        : null
    )
  }
  // A later listing must not forget a menu a chat confirmed; probes stay model-specific-only.
  const models =
    !success.offlineFallback &&
    (modelCatalogOwnership.usesModelSpecificAcpEfforts(identity.agent) ||
      modelCatalogOwnership.confirmsListedEffortAtSend(identity.agent))
      ? fillUnknownModelEfforts(success.models, priorModelEfforts(previous))
      : success.models
  if (models.length === 0) {
    return null
  }
  const { agent, fingerprint } = identity
  // Pi and agy listings name the model and level their settings start a chat on.
  const settings = source === 'discovery' ? success.configured : undefined
  const choice = settings?.model ? { modelId: settings.model, effort: settings.effort } : undefined
  const listing: AgentModelCatalogListing = {
    models: configuredDeclarationModels(
      models.map((model) => ({ ...model })),
      choice
    ),
    ...(success.fastModeSupport ? { fastModeSupport: success.fastModeSupport } : {}),
    origin: success.origin,
    at,
    ...(success.listsEveryModel ? { listsEveryModel: true } : {}),
    ...(typeof success.complete === 'boolean' ? { complete: success.complete } : {})
  }
  let configured = previous?.configured ?? null
  if (choice) {
    const facts = configuredDefaultFacts(choice, configured)
    configured = facts && { ...facts, at }
  } else if (settings) {
    // The listing read the agent's settings but could not tell where its chats start.
    configured = null
  }
  if (agent === 'pi' && source === 'discovery') {
    return agentModelCatalogEntry(agent, fingerprint, listing, null, configured)
  }
  return source === 'discovery'
    ? agentModelCatalogEntry(agent, fingerprint, listing, previous?.live ?? null, configured)
    : agentModelCatalogEntry(
        agent,
        fingerprint,
        previous?.discovered ?? null,
        previous?.discovered?.listsEveryModel
          ? relistedLiveListing(listing, previous.live, success.relisted)
          : listing,
        configured
      )
}

export function entryWithConfiguredDefault(
  entry: AgentModelCatalogEntry,
  choice: AgentModelCatalogConfiguredChoice | null,
  at: number,
  source: AgentModelCatalogListing | null = entry.live
): AgentModelCatalogEntry | null {
  if (modelCatalogOwnership.independentAgentModelCatalog(entry.agent)) {
    return null
  }
  const next = configuredDefaultFacts(choice, entry.configured)
  const { agent, fingerprint, discovered, live } = entry
  const models =
    live && live === source ? configuredDeclarationModels(live.models, choice) : live?.models
  const samePolicy =
    JSON.stringify(next) === JSON.stringify(configuredDefaultFacts(entry.configured))
  if (samePolicy && models === live?.models) {
    return null
  }
  const rebuilt = agentModelCatalogEntry(
    agent,
    fingerprint,
    discovered,
    live && models && models !== live.models ? { ...live, models } : live,
    samePolicy ? entry.configured : next && { ...next, at },
    entry.inputStamp,
    entry.unavailable,
    entry.verifiedAt
  )
  return withSeenRows(rebuilt, entry.seen)
}
