import {
  CrewRelevance,
  crewIdentityFingerprint,
  sameShownBindings,
  type CrewFacet,
  type CrewInvalidation
} from './crew-changes'
import type { CrewReadDependencies } from './crew-read-dependencies'
import type { CrewStatusPanes } from './crew-status-panes'
import { presentationCompletionRevision } from './orchestration-projection-facts'
import {
  patchCrewAssignmentStages,
  refreshCrewStatuses,
  type CrewHostDerivation
} from './crew-host-derivation'

/** True only when a single departed party is the sole party that filtered wakes since the last read. */
export function isCoveredByDepartedParty(
  departed: ReadonlySet<string>,
  partyRelevance: ReadonlyMap<string, CrewRelevance>,
  party: string | undefined
): boolean {
  return (
    party !== undefined &&
    departed.size === 1 &&
    partyRelevance.size === 1 &&
    departed.has(party) &&
    partyRelevance.has(party)
  )
}

/** Recomputes union relevance and terminal identity fingerprint after a read. */
export function recomputeCrewRelevanceAndIdentity(
  partyRelevance: ReadonlyMap<string, CrewRelevance>,
  previousRelevance: CrewRelevance | undefined,
  deps: CrewReadDependencies
): { relevance: CrewRelevance | undefined; identity: string | undefined } {
  // Keep previousRelevance when partyRelevance is empty so an unrebuilt scoped host never silently
  // drops its scope; unfiltered hosts clear relevance explicitly on reset or rebuild.
  let relevance: CrewRelevance | undefined = previousRelevance
  if (partyRelevance.size > 0) {
    // Kept while unchanged, so the session-write scope and its worktree cache hold across wakes.
    const union = CrewRelevance.union(partyRelevance.values())
    relevance = previousRelevance?.sameAs(union) ? previousRelevance : union
  }
  try {
    return { relevance, identity: relevance ? crewIdentityFingerprint(relevance, deps) : undefined }
  } catch {
    return { relevance, identity: undefined }
  }
}

/** Applies incremental status/name wakes onto a live CrewHostDerivation, falling back to a
 *  status-identity rebuild when a shown pane or handle binding changed. */
export function refreshCrewHostStatusOrNames(params: {
  previous: CrewHostDerivation
  deps: CrewReadDependencies
  depsFresh: boolean
  readFreshDependencies: () => CrewReadDependencies
  dirtyStatus: boolean
  renamed: ReadonlySet<string>
  relevance: CrewRelevance | undefined
  statusPanes: CrewStatusPanes
  keepScoped: boolean
  buildStatusIdentity: (deps: CrewReadDependencies) => CrewHostDerivation
}): { host: CrewHostDerivation; rebuilt: boolean; statusesFull: boolean } {
  const {
    previous,
    deps,
    depsFresh,
    readFreshDependencies,
    dirtyStatus,
    renamed,
    relevance,
    statusPanes,
    keepScoped,
    buildStatusIdentity
  } = params
  let rebuilt = false
  let statusesFull = true
  let host: CrewHostDerivation
  let finalDeps = deps
  if (dirtyStatus) {
    const read = statusPanes.current(previous.deps, deps, relevance)
    previous.registry.refreshRecordNames(deps.records, renamed)
    if (sameShownBindings(read.before, read.after, relevance)) {
      host = refreshCrewStatuses(previous, read.statuses)
    } else {
      rebuilt = true
      if (keepScoped) {
        statusesFull = read.full
        host = buildStatusIdentity(
          Object.assign(deps, {
            statuses: read.statuses,
            records: previous.deps.records
          })
        )
      } else {
        // Rebuilding without active partyRelevance promotes the host to unfiltered mode, so it
        // must read fresh runtime identity, fresh records, and full statuses.
        statusesFull = true
        finalDeps = depsFresh ? deps : readFreshDependencies()
        host = buildStatusIdentity(
          depsFresh && read.full ? Object.assign(finalDeps, { statuses: read.statuses }) : finalDeps
        )
      }
      host.registry.refreshRecordNames(finalDeps.records, renamed)
    }
  } else {
    host = previous
    host.registry.refreshRecordNames(deps.records, renamed)
  }
  return {
    rebuilt,
    statusesFull,
    host: {
      ...host,
      deps: {
        ...host.deps,
        name: finalDeps.name,
        openIdentityRead: finalDeps.openIdentityRead,
        openRuntimeIdentityRead: finalDeps.openRuntimeIdentityRead
      }
    }
  }
}

/** Patches stage-only assignment updates onto a live host, or marks `topology` dirty for a rebuild. */
export function applyCrewAssignmentPatches(
  host: CrewHostDerivation | undefined,
  patches: ReadonlySet<string>,
  dirty: Set<CrewFacet>
): CrewHostDerivation | undefined {
  if (host?.deps.db && host.completionRevision !== presentationCompletionRevision(host.deps.db)) {
    dirty.add('topology')
  }
  if (host && patches.size > 0 && !dirty.has('topology') && !dirty.has('records')) {
    const patched = patchCrewAssignmentStages(host, patches)
    if (patched) {
      return patched
    }
    dirty.add('topology')
  } else if (dirty.has('assignments')) {
    dirty.add('topology')
  }
  return host
}

/** Records admitted invalidation facets into the model's dirty sets; returns true for broad traffic. */
export function recordCrewInvalidation(
  facets: CrewInvalidation,
  renamed: Set<string>,
  trafficAddresses: Set<string>,
  dirty: Set<CrewFacet>
): boolean {
  for (const id of facets.recordIds ?? []) {
    renamed.add(id)
  }
  let broadTraffic = false
  if (facets.has('traffic')) {
    if (facets.trafficAddresses) {
      for (const address of facets.trafficAddresses) {
        trafficAddresses.add(address)
      }
    } else {
      broadTraffic = true
    }
  }
  for (const facet of facets) {
    dirty.add(
      facet === 'identity' ||
        facet === 'presentation-completions' ||
        (facet === 'assignments' && !facets.dispatchIds?.size)
        ? 'topology'
        : facet
    )
  }
  return broadTraffic
}
