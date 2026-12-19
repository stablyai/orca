// Kubernetes Lease leader election with an epoch fence (client-go semantics: a lease expires only after it has not
// changed for its duration in *our* observation, so clock skew between replicas doesn't matter; clock rate does).
// Every acquisition bumps leaseTransitions in the same resourceVersion-CAS update, and the epoch is
// leaseTransitions + 1, so epochs are >= 2 and strictly increase per term (a single-replica coordinator uses 1).
import { KubeApiError } from './k8s-api.mjs'

export const REPLICA_EPOCH_ANNOTATION = 'orca.coordinator/replica-epoch'
export const REPLICA_DBS_ANNOTATION = 'orca.coordinator/replica-dbs'

export function epochOf(lease) {
  return (lease?.spec?.leaseTransitions ?? 0) + 1
}

function microTime(nowUnixMs) {
  return new Date(nowUnixMs).toISOString().replace(/\.(\d{3})Z$/, '.$1000Z')
}

export class LeaseElection {
  /**
   * @param {object} options
   * @param {(method: string, path: string, body?: unknown, contentType?: string) => Promise<any>} options.api
   * @param {string} options.namespace
   * @param {string} options.name
   * @param {string} options.identity this pod's name
   * @param {number} options.leaseDurationMs 15 s
   * @param {() => number} options.monotonicMs
   * @param {() => number} options.wallMs
   */
  constructor({ api, namespace, name, identity, leaseDurationMs, monotonicMs, wallMs }) {
    this.api = api
    this.path = `/apis/coordination.k8s.io/v1/namespaces/${namespace}/leases/${name}`
    this.collection = `/apis/coordination.k8s.io/v1/namespaces/${namespace}/leases`
    this.name = name
    this.namespace = namespace
    this.identity = identity
    this.leaseDurationMs = leaseDurationMs
    this.monotonicMs = monotonicMs
    this.wallMs = wallMs
    this.observed = undefined
    this.observedAtMs = 0
  }

  observe(lease) {
    if (lease?.metadata?.resourceVersion !== this.observed?.metadata?.resourceVersion) {
      this.observed = lease
      this.observedAtMs = this.monotonicMs()
    }
    return lease
  }

  async read() {
    try {
      return this.observe(await this.api('GET', this.path))
    } catch (error) {
      if (error instanceof KubeApiError && error.status === 404) {
        this.observed = undefined
        return undefined
      }
      throw error
    }
  }

  /** True when nobody holds the lease, or its holder hasn't renewed within the duration we observed. */
  isFree(lease) {
    const holder = lease?.spec?.holderIdentity
    if (!lease || !holder) {
      return true
    }
    if (holder === this.identity) {
      return true
    }
    return this.monotonicMs() - this.observedAtMs > this.leaseDurationMs
  }

  /** One attempt; returns the epoch when this replica now holds a new term, undefined otherwise. */
  async tryAcquire() {
    const lease = await this.read()
    if (!this.isFree(lease)) {
      return undefined
    }
    const now = microTime(this.wallMs())
    const spec = {
      holderIdentity: this.identity,
      leaseDurationSeconds: Math.round(this.leaseDurationMs / 1000),
      acquireTime: now,
      renewTime: now,
      leaseTransitions: (lease?.spec?.leaseTransitions ?? 0) + 1
    }
    try {
      const written = lease
        ? await this.api('PUT', this.path, { ...lease, spec: { ...lease.spec, ...spec } })
        : await this.api('POST', this.collection, {
            apiVersion: 'coordination.k8s.io/v1',
            kind: 'Lease',
            metadata: { name: this.name, namespace: this.namespace },
            spec
          })
      this.observe(written)
      this.held = written
      return epochOf(written)
    } catch (error) {
      if (error instanceof KubeApiError && (error.status === 409 || error.status === 422)) {
        return undefined
      }
      throw error
    }
  }

  /**
   * Renews the held term. Throws LeaseLostError only when a read shows another holder or term; other errors (API
   * down, timeouts, repeated conflicts) propagate and the caller's renew deadline decides.
   */
  async renew(annotations) {
    const epoch = epochOf(this.held)
    const update = (lease) => ({
      ...lease,
      metadata: {
        ...lease.metadata,
        annotations: { ...lease.metadata.annotations, ...annotations }
      },
      spec: { ...lease.spec, renewTime: microTime(this.wallMs()) }
    })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const base = attempt === 0 ? this.held : await this.read()
      if (base?.spec?.holderIdentity !== this.identity || epochOf(base) !== epoch) {
        throw new LeaseLostError(base)
      }
      try {
        this.held = this.observe(await this.api('PUT', this.path, update(base)))
        return this.held
      } catch (error) {
        if (!(error instanceof KubeApiError && error.status === 409)) {
          throw error
        }
      }
    }
    // Still ours after a re-read: contention, not loss; the caller's renew deadline decides.
    throw new Error('renew kept conflicting while this replica still holds the term')
  }

  /** Clean stop: hand the lease over at once (ReleaseOnCancel). Only after every guarded effect stopped. */
  async release() {
    if (!this.held) {
      return
    }
    const base = await this.read()
    if (base?.spec?.holderIdentity !== this.identity || epochOf(base) !== epochOf(this.held)) {
      return
    }
    await this.api('PUT', this.path, {
      ...base,
      spec: { ...base.spec, holderIdentity: '', leaseDurationSeconds: 1 }
    })
    this.held = undefined
  }
}

export class LeaseLostError extends Error {
  constructor(lease) {
    super(
      `Lease lost: now held by ${lease?.spec?.holderIdentity || 'nobody'} in term ${epochOf(lease)}`
    )
  }
}
