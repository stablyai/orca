import type { StructuredAgentResolutionOperation } from '../agent-launch/structured-agent-command-resolution'
import { resolveHiddenProbeCwdAsync } from '../../lib/hidden-probe-cwd'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import type {
  AgentModelCatalogService,
  AgentModelCatalogServiceDeps
} from './agent-model-catalog-service-contract'
import { agentModelCatalogScopeFingerprint } from './agent-model-catalog-fingerprint'
import { independentAgentModelCatalog } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import {
  PendingCatalogEnvironment,
  type AgentModelCatalogLookup,
  type AgentModelCatalogResolvedProbe,
  type AgentModelCatalogStampScope
} from './agent-model-catalog-discovery'
import { sessionWorkspacePath, type AgentModelCatalogRecord } from './agent-model-catalog-workspace'
import type { AgentSessionUnavailable } from '#shared/agent-session/failures/agent-session-availability'
import { agentModelCatalogCommandRefusal } from './agent-model-catalog-failures'

type ScopeParams = Omit<Parameters<AgentModelCatalogService['read']>[0], 'relist'> & {
  /** Read once the lookup settles, so a Refresh pressed during it still rechecks. */
  relistRequested: () => boolean
  /** The inputs it observed are checked; the shell lookup reruns next. */
  onRecover: () => void
  onSuperseded?: (fingerprint: string) => void
}

type OrderedScopeParams = ScopeParams & {
  advanceLookup: () => void
  observe: (
    fingerprint: string,
    stamp: string | undefined,
    scope?: AgentModelCatalogStampScope
  ) => boolean
}

type ResolvedScope = {
  base: string
  fingerprint: string
  exact: boolean
  accountListing?: boolean
  cwd?: string
  resolved?: AgentModelCatalogResolvedProbe
  unavailable?: AgentSessionUnavailable
}

/** Discovery follows launch configuration, never session picks. */
export async function resolveAgentModelCatalogScope(
  deps: AgentModelCatalogServiceDeps,
  params: ScopeParams,
  record: AgentModelCatalogRecord | undefined,
  base: string,
  home: AgentSessionAccountHome | null,
  current: () => boolean = () => true,
  operation?: StructuredAgentResolutionOperation
): Promise<ResolvedScope | null> {
  const inputs = deps.store.captureCatalogInputs()
  let observed: string | undefined
  const signal = operation?.signal
  signal?.addEventListener('abort', inputs.release, { once: true })
  try {
    const ordered: OrderedScopeParams = {
      ...params,
      observe: (key, stamp, scope) => {
        observed = key
        return inputs.observe(key, stamp, scope)
      },
      advanceLookup: inputs.recover
    }
    let retry = !params.savedOnly && !independentAgentModelCatalog(params.agent)
    for (;;) {
      const scope = await resolveScope(deps, ordered, record, base, home, current, operation)
      if (scope) {
        const { fingerprint, resolved } = scope
        if (inputs.matches(fingerprint, resolved?.inputStamp, resolved?.alternateInputStamp)) {
          return scope
        }
      }
      if (!observed || !current()) {
        return null
      }
      // A launch can supersede an active picker without starting the listing it now needs.
      if (!retry || !deps.store.probeDue(observed)) {
        params.onSuperseded?.(observed)
        return null
      }
      retry = false
      inputs.recover()
    }
  } finally {
    signal?.removeEventListener('abort', inputs.release)
    inputs.release()
  }
}

/** Null once the reader is gone. Not async: a wait here would let the reader leave unnoticed. */
function resolveScope(
  deps: AgentModelCatalogServiceDeps,
  params: OrderedScopeParams,
  record: AgentModelCatalogRecord | undefined,
  base: string,
  home: AgentSessionAccountHome | null,
  current: () => boolean,
  operation?: StructuredAgentResolutionOperation
): Promise<ResolvedScope | null> | ResolvedScope | null {
  if (!current()) {
    return null
  }
  if (!home) {
    return { base, fingerprint: base, exact: false }
  }
  if (record && !isNativeLocalLocation(record.location)) {
    return { base, fingerprint: base, exact: false }
  }
  return params.legacy || !independentAgentModelCatalog(params.agent)
    ? resolveInputsScope(deps, params, record, base, home, current, operation)
    : resolveAccountScope(deps, params, record, base, home, current, operation)
}

/** Looks the launch up from its snapshot, then reruns the shell when a refresh asks or one is due. */
async function resolveInputsScope(
  deps: AgentModelCatalogServiceDeps,
  params: OrderedScopeParams,
  record: AgentModelCatalogRecord | undefined,
  base: string,
  home: AgentSessionAccountHome,
  current: () => boolean,
  operation?: StructuredAgentResolutionOperation
): Promise<ResolvedScope | null> {
  const probe = deps.probes?.[params.agent]
  const legacyAccount = independentAgentModelCatalog(params.agent)
  const fingerprint = legacyAccount
    ? agentModelCatalogScopeFingerprint(base, 'legacy-account')
    : base
  const cwd = legacyAccount
    ? undefined
    : (params.workspacePath ?? (record ? await sessionWorkspacePath(deps, record) : undefined))
  const lookUp = (lookup: AgentModelCatalogLookup) =>
    legacyAccount
      ? probe?.resolveLegacy?.(home, operation, lookup)
      : probe?.resolve?.(home, cwd ?? '', lookup, operation)
  const observe = (resolved: AgentModelCatalogResolvedProbe | null | undefined): boolean =>
    (params.savedOnly && resolved?.inputStamp === undefined) ||
    params.observe(fingerprint, resolved?.inputStamp, resolved ?? undefined)
  let pending = false
  let resolved = await lookUp(params.savedOnly ? 'saved' : 'snapshot')?.catch((error: unknown) => {
    pending = error instanceof PendingCatalogEnvironment
    return null
  })
  if (!current() || (!pending && !observe(resolved))) {
    return null
  }
  if (
    !params.savedOnly &&
    (pending || params.relistRequested() || deps.store.probeDue(fingerprint))
  ) {
    if (!pending) {
      params.onRecover()
    }
    params.advanceLookup()
    resolved = await lookUp('recover')?.catch(() => null)
    if (!current() || !observe(resolved)) {
      return null
    }
  }
  return { base, fingerprint, exact: false, ...(resolved ? { resolved } : {}) }
}

async function resolveAccountScope(
  deps: AgentModelCatalogServiceDeps,
  params: OrderedScopeParams,
  record: AgentModelCatalogRecord | undefined,
  base: string,
  home: AgentSessionAccountHome,
  current: () => boolean,
  operation?: StructuredAgentResolutionOperation
): Promise<ResolvedScope | null> {
  const probe = deps.probes?.[params.agent]
  // The list belongs to the account and the CLI a chat here would launch, not to this folder:
  // resolve the executable where the chat runs, but list from an empty Orca-owned folder so the
  // listing reads only account settings (a home folder can hold another account's settings as
  // project settings) and every workspace sharing that invocation shares one listing. A command
  // line that may name files in the chat's folder lists there instead (`catalogListingDirectory`).
  let listIn: string
  try {
    listIn = await resolveHiddenProbeCwdAsync()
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
  let resolved = await resolve(savedOnly() ? 'saved' : 'snapshot')
  if (!current()) {
    return null
  }
  const observe = () =>
    !resolved ||
    (savedOnly() && resolved.inputStamp === undefined) ||
    params.observe(scopeKey(resolved), resolved.inputStamp)
  if (!observe()) {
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
    params.advanceLookup()
    const snapshot = resolved
    failure = undefined
    const recovered = await resolve('recover')
    resolved = recovered ?? (agentModelCatalogCommandRefusal(failure) ? null : snapshot)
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
  if (recovering && !observe()) {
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
