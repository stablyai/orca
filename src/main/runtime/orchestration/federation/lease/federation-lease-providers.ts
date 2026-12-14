import type { FederationAwayReason } from '../../../../../shared/orchestration/federation/federation-lease-contract'

/** What other parts of the coordinator say about hosts: which are down on purpose (a suspended pool
 *  member, a quiet laptop), and which an evidence provider may judge (pods, not laptops or servers). */
export class FederationLeaseProviders {
  private readonly away = new Set<() => ReadonlyMap<string, FederationAwayReason>>()
  private readonly evidenceScopes = new Set<() => ReadonlySet<string>>()
  private readonly busyServers = new Set<() => ReadonlySet<string>>()
  private readonly joinedServers = new Set<() => ReadonlySet<string>>()
  private readonly rechecks = new Set<string>()

  registerAway(provider: () => ReadonlyMap<string, FederationAwayReason>): () => void {
    this.away.add(provider)
    return () => this.away.delete(provider)
  }

  /** namePattern: hosts whose paired name matches may be judged by evidence (the owner's setting). */
  constructor(private readonly namePattern: RegExp | null = null) {}

  /** Servers running work the lease cannot see as dispatches (e.g. command jobs): leased like the rest. */
  registerBusyServers(provider: () => ReadonlySet<string>): () => void {
    this.busyServers.add(provider)
    return () => this.busyServers.delete(provider)
  }

  busyServerIds(): Set<string> {
    return idsOf(this.busyServers)
  }

  /** Servers that joined and answer (a new pool pod): leased from their join, before any work. */
  registerJoinedServers(provider: () => ReadonlySet<string>): () => void {
    this.joinedServers.add(provider)
    return () => this.joinedServers.delete(provider)
  }

  joinedServerIds(): Set<string> {
    return idsOf(this.joinedServers)
  }

  /** A host probed on the next tick whatever its work: a pod that reconnected may be a recreated one. */
  recheck(environmentId: string): void {
    this.rechecks.add(environmentId)
  }

  /** The hosts asked to be rechecked since the last call; each is asked once. */
  takeRechecks(): Set<string> {
    const ids = new Set(this.rechecks)
    this.rechecks.clear()
    return ids
  }

  /** Evidence is asked only for hosts in a registered scope or matching the name pattern, never by default. */
  registerEvidenceScope(provider: () => ReadonlySet<string>): () => void {
    this.evidenceScopes.add(provider)
    return () => this.evidenceScopes.delete(provider)
  }

  /** Hosts a pool says are down on purpose now (suspended or parked). */
  poolAwayIds(): Set<string> {
    const ids = new Set<string>()
    for (const provider of this.away) {
      for (const [id, reason] of readSafely(() => provider()) ?? []) {
        if (reason === 'pool_suspended') {
          ids.add(id)
        }
      }
    }
    return ids
  }

  awayFor(environmentId: string): FederationAwayReason | null {
    for (const provider of this.away) {
      const reason = readSafely(() => provider().get(environmentId))
      if (reason) {
        return reason
      }
    }
    return null
  }

  /** A host in a registered scope, or one the owner's name pattern names: the pattern is an explicit
   *  setting, so a registry that scopes other hosts (a pool) does not take it away. */
  evidenceAllowed(environmentId: string, environmentName: string | null): boolean {
    if (environmentName !== null && this.namePattern?.test(environmentName) === true) {
      return true
    }
    return [...this.evidenceScopes].some((scope) => readSafely(() => scope().has(environmentId)))
  }
}

function idsOf(providers: ReadonlySet<() => ReadonlySet<string>>): Set<string> {
  const ids = new Set<string>()
  for (const provider of providers) {
    for (const id of readSafely(() => provider()) ?? []) {
      ids.add(id)
    }
  }
  return ids
}

function readSafely<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch (error) {
    console.warn('[orchestration] Federation lease provider failed:', error)
    return undefined
  }
}

/** ORCA_FEDERATION_EVIDENCE_NAMES: a pattern of paired server names the evidence command may judge. */
export function evidenceNamePattern(env: NodeJS.ProcessEnv = process.env): RegExp | null {
  const source = env.ORCA_FEDERATION_EVIDENCE_NAMES?.trim()
  if (!source) {
    return null
  }
  try {
    return new RegExp(source)
  } catch {
    console.warn('[orchestration] ORCA_FEDERATION_EVIDENCE_NAMES is not a valid pattern; ignored.')
    return null
  }
}
