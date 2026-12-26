import type { StructuredAgentResolutionOperation } from '../agent-launch/structured-agent-command-resolution'
import { resolveHiddenProbeCwd } from '../../lib/hidden-probe-cwd'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isNativeLocalLocation } from '../../../shared/execution-host/execution-host'
import type {
  AgentModelCatalogService,
  AgentModelCatalogServiceDeps
} from './agent-model-catalog-service-contract'
import { agentModelCatalogScopeFingerprint } from './agent-model-catalog-fingerprint'
import { independentAgentModelCatalog } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type {
  AgentModelCatalogLookup,
  AgentModelCatalogResolvedProbe
} from './agent-model-catalog-discovery'
import { sessionWorkspacePath, type AgentModelCatalogRecord } from './agent-model-catalog-workspace'
import type { AgentSessionUnavailable } from '../../../shared/agent-session/failures/agent-session-availability'
import { agentModelCatalogCommandRefusal } from './agent-model-catalog-failures'

type ScopeParams = Omit<Parameters<AgentModelCatalogService['read']>[0], 'relist'> & {
  /** Read once the lookup settles, so a Refresh pressed during it still rechecks. */
  relistRequested: () => boolean
  /** The inputs it observed are checked; the shell lookup reruns next. */
  onRecover: () => void
}

type ProbeLookup = (
  lookup: AgentModelCatalogLookup
) => Promise<AgentModelCatalogResolvedProbe | null> | undefined

/** Looks the launch up from its snapshot, then reruns the shell when a refresh asks or one is due.
 *  Null once the reader is gone. */
async function probeListingInputs(
  deps: AgentModelCatalogServiceDeps,
  params: ScopeParams,
  fingerprint: string,
  current: () => boolean,
  lookUp: ProbeLookup
): Promise<{ resolved: AgentModelCatalogResolvedProbe | null | undefined } | null> {
  const observe = (
    resolved: AgentModelCatalogResolvedProbe | null | undefined,
    generation: number
  ): boolean =>
    !params.savedOnly || resolved?.inputStamp !== undefined
      ? deps.store.observeInputs(fingerprint, resolved?.inputStamp, generation)
      : true
  let generation = deps.store.beginInputObservation()
  let resolved = await lookUp(params.savedOnly ? 'saved' : 'snapshot')?.catch(() => null)
  if (!current() || !observe(resolved, generation)) {
    return null
  }
  if (!params.savedOnly && (params.relistRequested() || deps.store.probeDue(fingerprint))) {
    params.onRecover()
    generation = deps.store.beginInputObservation()
    resolved = await lookUp('recover')?.catch(() => null)
  }
  if (!current() || !observe(resolved, generation)) {
    return null
  }
  return { resolved }
}

const listedAs = (
  base: string,
  fingerprint: string,
  resolved: AgentModelCatalogResolvedProbe | null | undefined
) => ({ base, fingerprint, exact: false, ...(resolved ? { resolved } : {}) })

/** Discovery follows launch configuration, never session picks. */
export async function resolveAgentModelCatalogScope(
  deps: AgentModelCatalogServiceDeps,
  params: ScopeParams,
  record: AgentModelCatalogRecord | undefined,
  base: string,
  home: AgentSessionAccountHome | null,
  current: () => boolean = () => true,
  operation?: StructuredAgentResolutionOperation
): Promise<{
  base: string
  fingerprint: string
  exact: boolean
  accountListing?: boolean
  cwd?: string
  resolved?: AgentModelCatalogResolvedProbe
  unavailable?: AgentSessionUnavailable
} | null> {
  if (!current()) {
    return null
  }
  if (!home) {
    return { base, fingerprint: base, exact: false }
  }
  if (record && !isNativeLocalLocation(record.location)) {
    return { base, fingerprint: base, exact: false }
  }
  const probe = deps.probes?.[params.agent]
  if (!independentAgentModelCatalog(params.agent)) {
    const cwd =
      params.workspacePath ?? (record ? await sessionWorkspacePath(deps, record) : undefined)
    const probed = await probeListingInputs(deps, params, base, current, (lookup) =>
      probe?.resolve?.(home, cwd ?? '', lookup, operation)
    )
    return probed && listedAs(base, base, probed.resolved)
  }
  if (params.legacy) {
    const fingerprint = agentModelCatalogScopeFingerprint(base, 'legacy-account')
    const probed = await probeListingInputs(deps, params, fingerprint, current, (lookup) =>
      probe?.resolveLegacy?.(home, operation, lookup)
    )
    return probed && listedAs(base, fingerprint, probed.resolved)
  }
  // The list belongs to the account and the CLI a chat here would launch, not to this folder:
  // resolve the executable where the chat runs, but list from an empty Orca-owned folder so the
  // listing reads only account settings (a home folder can hold another account's settings as
  // project settings) and every workspace sharing that invocation shares one listing. A command
  // line that may name files in the chat's folder lists there instead (`catalogListingDirectory`).
  let listIn: string
  try {
    listIn = resolveHiddenProbeCwd()
  } catch {
    return { base, fingerprint: base, exact: false }
  }
  // A workspace this host can't inspect lists as the account does (its default stays unknown),
  // never from wherever Orca itself runs.
  const cwd =
    params.workspacePath === null
      ? listIn
      : (params.workspacePath ?? (record ? await sessionWorkspacePath(deps, record) : listIn))
  if (!current()) {
    return null
  }
  if (!cwd) {
    return { base, fingerprint: base, exact: false, cwd: listIn }
  }
  // A relative PATH entry can refuse one folder's Command and not another's.
  const refusedKey = agentModelCatalogScopeFingerprint(base, listIn, { refusedIn: cwd })
  let failure: unknown
  const resolve = (lookup: AgentModelCatalogLookup) =>
    probe?.resolve?.(home, listIn, lookup, operation, cwd).catch((error: unknown) => {
      failure = error
      return null
    })
  const scopeKey = (resolved: AgentModelCatalogResolvedProbe | null | undefined) =>
    agentModelCatalogScopeFingerprint(base, listIn, resolved?.identity)
  // Fixed when its readers asked: no chat closing later turns a shared refresh passive.
  const savedOnly = () => !!params.savedOnly
  let generation = deps.store.beginInputObservation()
  let resolved = await resolve(savedOnly() ? 'saved' : 'snapshot')
  if (!current()) {
    return null
  }
  if (
    resolved &&
    (!savedOnly() || resolved.inputStamp !== undefined) &&
    !deps.store.observeInputs(scopeKey(resolved), resolved.inputStamp, generation)
  ) {
    return null
  }
  // Rerun shells only for reads due to list or refresh; saved-only reads must remain passive.
  const recovering =
    !savedOnly() &&
    (params.relistRequested() ||
      (resolved
        ? deps.store.probeDue(scopeKey(resolved))
        : !deps.store.hasActiveFailure(refusedKey)))
  if (recovering) {
    params.onRecover()
    const snapshot = resolved
    const snapshotGeneration = generation
    failure = undefined
    const recoverGeneration = deps.store.beginInputObservation()
    const recovered = await resolve('recover')
    if (recovered) {
      resolved = recovered
      generation = recoverGeneration
    } else {
      resolved = agentModelCatalogCommandRefusal(failure) ? null : snapshot
      generation = snapshotGeneration
    }
  }
  if (!current()) {
    return null
  }
  if (probe?.resolve && !resolved) {
    const refusal = agentModelCatalogCommandRefusal(failure)
    // Only a recheck records a refusal; a held one stands while this lookup still gives it.
    const unavailable =
      refusal && (recovering || deps.store.failure(refusedKey)?.unavailable) ? refusal : null
    if (recovering && unavailable) {
      deps.store.probeFailed(refusedKey, params.agent, failure)
    }
    return unavailable
      ? { base, fingerprint: refusedKey, exact: false, cwd: listIn, unavailable }
      : null
  }
  if (
    resolved &&
    (!savedOnly() || resolved.inputStamp !== undefined) &&
    !deps.store.observeInputs(scopeKey(resolved), resolved.inputStamp, generation)
  ) {
    return null
  }
  return {
    base,
    fingerprint: scopeKey(resolved),
    exact: true,
    // The account's own listing (prewarm names no folder or chat) seeds what unlisted folders show.
    accountListing: !record && params.workspacePath === undefined && !params.legacy,
    cwd: listIn,
    ...(resolved ? { resolved } : {})
  }
}
