import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'

export type PairedRuntimeBrowserClientHostStart = {
  environmentId: string
  pairingRevision: number
  authorityRuntimeId: string
}

type RegisteredBrowserClientHost<Start> = {
  start(): Promise<BrowserClientHostLeaseAuthority>
  replaceAuthority(input: Start): Promise<BrowserClientHostLeaseAuthority>
  retirePage(browserPageId: string, pageHostGeneration: number): Promise<boolean>
  hostsPage(browserPageId: string): boolean
  close(error?: Error): Promise<boolean>
  whenClosed(): Promise<void>
}

type PairedRuntimeBrowserClientHostRegistryOptions<
  Start extends PairedRuntimeBrowserClientHostStart
> = {
  createComposition(input: Start): RegisteredBrowserClientHost<Start>
  /** A new lease began starting (a cache hit or authority swap is not one). */
  onCreated?(environmentId: string): void
}

/** Names one lease, so a queued retirement cannot close a later lease for the same server. */
export type PairedRuntimeBrowserClientHostLease = object

type EnvironmentHostRecord<Start> = {
  pairingRevision: number
  authorityRuntimeId: string
  composition: RegisteredBrowserClientHost<Start>
  authority: Promise<BrowserClientHostLeaseAuthority>
  cleanupPending: boolean
}

export class PairedRuntimeBrowserClientHostRegistry<
  Start extends PairedRuntimeBrowserClientHostStart = PairedRuntimeBrowserClientHostStart
> {
  private readonly hosts = new Map<string, EnvironmentHostRecord<Start>>()
  private readonly operations = new Map<string, Promise<void>>()
  private closePromise: Promise<void> | null = null
  private closed = false

  constructor(private readonly options: PairedRuntimeBrowserClientHostRegistryOptions<Start>) {}

  start(input: Start): Promise<BrowserClientHostLeaseAuthority> {
    if (this.closed) {
      return Promise.reject(new Error('paired_runtime_browser_client_host_registry_closed'))
    }
    return this.enqueue(input.environmentId, async () => {
      if (this.closed) {
        throw new Error('paired_runtime_browser_client_host_registry_closed')
      }
      const existing = this.hosts.get(input.environmentId)
      if (existing?.cleanupPending) {
        throw new Error('paired_runtime_browser_client_host_cleanup_pending')
      }
      if (
        existing?.pairingRevision === input.pairingRevision &&
        existing.authorityRuntimeId === input.authorityRuntimeId
      ) {
        return existing.authority
      }
      if (existing?.pairingRevision === input.pairingRevision) {
        existing.authorityRuntimeId = input.authorityRuntimeId
        existing.authority = existing.composition.replaceAuthority(input)
        try {
          return await existing.authority
        } catch (error) {
          await this.cleanupFailedStart(input.environmentId, existing, error)
          throw error
        }
      }
      if (existing) {
        let settled = false
        try {
          settled = await existing.composition.close(
            new Error('Browser client host environment authority was replaced')
          )
        } catch (error) {
          this.retainCleanupTombstone(input.environmentId, existing)
          throw error
        }
        if (!settled) {
          this.retainCleanupTombstone(input.environmentId, existing)
          throw new Error('paired_runtime_browser_client_host_cleanup_pending')
        }
        this.hosts.delete(input.environmentId)
      }
      const composition = this.options.createComposition(input)
      const authority = composition.start()
      const record = {
        pairingRevision: input.pairingRevision,
        authorityRuntimeId: input.authorityRuntimeId,
        composition,
        authority,
        cleanupPending: false
      }
      this.hosts.set(input.environmentId, record)
      this.options.onCreated?.(input.environmentId)
      try {
        return await authority
      } catch (error) {
        await this.cleanupFailedStart(input.environmentId, record, error)
        throw error
      }
    })
  }

  environmentIds(): string[] {
    return [...this.hosts.keys()]
  }

  /** Each server's current lease, including one still starting. */
  leases(): ReadonlyMap<string, PairedRuntimeBrowserClientHostLease> {
    return new Map(this.hosts)
  }

  hostsPage(environmentId: string, browserPageId: string): boolean {
    const record = this.hosts.get(environmentId)
    return (
      record !== undefined && !record.cleanupPending && record.composition.hostsPage(browserPageId)
    )
  }

  retirePage(
    environmentId: string,
    browserPageId: string,
    pageHostGeneration: number
  ): Promise<boolean> {
    return this.enqueue(environmentId, async () => {
      const record = this.hosts.get(environmentId)
      if (!record) {
        return false
      }
      await record.authority
      return record.composition.retirePage(browserPageId, pageHostGeneration)
    })
  }

  closeEnvironment(environmentId: string, error?: Error): Promise<boolean> {
    return this.enqueue(environmentId, () => this.closeEnvironmentRecord(environmentId, error))
  }

  /** Waits for deferred page teardown before callers clear partition storage. With `lease`, only
   *  that lease is retired: a later one for the same server (re-added meanwhile) is left alone. */
  async retireEnvironment(
    environmentId: string,
    error?: Error,
    lease?: PairedRuntimeBrowserClientHostLease
  ): Promise<boolean> {
    const pendingCleanup: Promise<void>[] = []
    try {
      return await this.enqueue(environmentId, async () => {
        const record = this.hosts.get(environmentId)
        if (lease !== undefined && record !== lease) {
          return false
        }
        try {
          const settled = await this.closeEnvironmentRecord(environmentId, error)
          if (!settled && record) {
            pendingCleanup.push(record.composition.whenClosed())
          }
          return settled
        } catch (closeError) {
          if (record) {
            pendingCleanup.push(record.composition.whenClosed())
          }
          throw closeError
        }
      })
    } finally {
      await Promise.all(pendingCleanup.map((cleanup) => cleanup.catch(() => undefined)))
    }
  }

  /** Retires only `lease`; with none (the server held only a route) there is nothing to retire. */
  retireLease(
    environmentId: string,
    lease: PairedRuntimeBrowserClientHostLease | undefined,
    error: Error
  ): Promise<boolean> {
    return lease === undefined
      ? Promise.resolve(false)
      : this.retireEnvironment(environmentId, error, lease)
  }

  private async closeEnvironmentRecord(environmentId: string, error?: Error): Promise<boolean> {
    const record = this.hosts.get(environmentId)
    if (!record) {
      return false
    }
    let settled = false
    try {
      settled = await record.composition.close(error)
    } catch (closeError) {
      this.retainCleanupTombstone(environmentId, record)
      throw closeError
    }
    if (settled && this.hosts.get(environmentId) === record) {
      this.hosts.delete(environmentId)
    } else if (!settled) {
      this.retainCleanupTombstone(environmentId, record)
    }
    return settled
  }

  close(): Promise<void> {
    this.closed = true
    this.closePromise ??= this.closeAllEnvironments()
    return this.closePromise
  }

  private enqueue<T>(environmentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.operations.get(environmentId) ?? Promise.resolve()
    const result = previous.then(operation, operation)
    const tracked = result.then(
      () => undefined,
      () => undefined
    )
    this.operations.set(environmentId, tracked)
    void tracked.finally(() => {
      if (this.operations.get(environmentId) === tracked) {
        this.operations.delete(environmentId)
      }
    })
    return result
  }

  private async closeAllEnvironments(): Promise<void> {
    const environmentIds = new Set([...this.hosts.keys(), ...this.operations.keys()])
    const results = await Promise.allSettled(
      [...environmentIds].map((environmentId) =>
        this.closeEnvironment(environmentId, new Error('Browser client host registry is closed'))
      )
    )
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (failures.length > 0) {
      throw new AggregateError(failures, 'Browser client host registry cleanup failed')
    }
  }

  private async cleanupFailedStart(
    environmentId: string,
    record: EnvironmentHostRecord<Start>,
    error: unknown
  ): Promise<void> {
    const cleanupSettled = await record.composition.close(asError(error)).catch(() => false)
    if (cleanupSettled && this.hosts.get(environmentId) === record) {
      this.hosts.delete(environmentId)
    } else {
      this.retainCleanupTombstone(environmentId, record)
    }
  }

  private retainCleanupTombstone(
    environmentId: string,
    record: EnvironmentHostRecord<Start>
  ): void {
    if (record.cleanupPending) {
      return
    }
    record.cleanupPending = true
    // A failed cleanup has nothing left to wait for; keeping the tombstone would refuse new hosts until restart.
    void record.composition
      .whenClosed()
      .catch(() => undefined)
      .then(() =>
        this.enqueue(environmentId, async () => {
          if (this.hosts.get(environmentId) === record) {
            this.hosts.delete(environmentId)
          }
        })
      )
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
