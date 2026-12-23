import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { BrowserClientHostIdleRelease } from './browser-client-host-idle-release'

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
  /** Hosts no page and runs no command: its lease is held while it hosts pages and released two
   *  minutes after the last one. On a WSL host the lease is idle-passive and never holds it awake. */
  isIdle(): boolean
  close(error?: Error): Promise<boolean>
  whenClosed(): Promise<void>
}

type PairedRuntimeBrowserClientHostRegistryOptions<
  Start extends PairedRuntimeBrowserClientHostStart
> = {
  /** onActivitySettled must fire whenever a command or inventory refresh settles. */
  createComposition(
    input: Start,
    hooks: { onActivitySettled(): void }
  ): RegisteredBrowserClientHost<Start>
  idleReleaseMs?: number
}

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
  private readonly idleRelease: BrowserClientHostIdleRelease

  constructor(private readonly options: PairedRuntimeBrowserClientHostRegistryOptions<Start>) {
    this.idleRelease = new BrowserClientHostIdleRelease({
      idleMs: options.idleReleaseMs,
      release: (environmentId, token) => this.releaseIdleEnvironment(environmentId, token)
    })
  }

  start(input: Start): Promise<BrowserClientHostLeaseAuthority> {
    if (this.closed) {
      return Promise.reject(new Error('paired_runtime_browser_client_host_registry_closed'))
    }
    return this.enqueue(input.environmentId, async () => {
      if (this.closed) {
        throw new Error('paired_runtime_browser_client_host_registry_closed')
      }
      // Every start is a caller about to place or recover pages.
      this.idleRelease.arm(input.environmentId)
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
      const composition = this.options.createComposition(input, {
        onActivitySettled: () => this.idleRelease.arm(input.environmentId)
      })
      const authority = composition.start()
      const record = {
        pairingRevision: input.pairingRevision,
        authorityRuntimeId: input.authorityRuntimeId,
        composition,
        authority,
        cleanupPending: false
      }
      this.hosts.set(input.environmentId, record)
      try {
        return await authority
      } catch (error) {
        await this.cleanupFailedStart(input.environmentId, record, error)
        throw error
      }
    })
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
      try {
        return await record.composition.retirePage(browserPageId, pageHostGeneration)
      } finally {
        this.idleRelease.arm(environmentId)
      }
    })
  }

  closeEnvironment(environmentId: string, error?: Error): Promise<boolean> {
    return this.enqueue(environmentId, () => this.closeEnvironmentRecord(environmentId, error))
  }

  captureRetirement(
    environmentId: string,
    captureRouteRetirement: () => (() => void) | undefined,
    error: Error
  ): (() => Promise<void>) | undefined {
    if (
      !this.hosts.has(environmentId) &&
      !this.operations.has(environmentId) &&
      !captureRouteRetirement()
    ) {
      return
    }
    const captured = this.enqueue(environmentId, async () => ({
      authority: this.hosts.get(environmentId)?.authority,
      retireRoute: captureRouteRetirement()
    }))
    return async () => {
      const owner = await captured
      await this.retireEnvironment(environmentId, error, (authority) => {
        if (authority && authority !== owner.authority) {
          return false
        }
        owner.retireRoute?.()
        return true
      })
    }
  }

  /** Waits for deferred page teardown before callers clear partition storage. */
  async retireEnvironment(
    environmentId: string,
    error?: Error,
    retireOwner?: (authority: EnvironmentHostRecord<Start>['authority'] | undefined) => boolean
  ): Promise<boolean> {
    let pendingCleanup: Promise<void> | undefined
    try {
      return await this.enqueue(environmentId, async () => {
        const record = this.hosts.get(environmentId)
        if (retireOwner && !retireOwner(record?.authority)) {
          return false
        }
        try {
          return await this.closeEnvironmentRecord(environmentId, error)
        } finally {
          if (record && this.hosts.get(environmentId) === record) {
            pendingCleanup = record.composition.whenClosed()
          }
        }
      })
    } finally {
      await pendingCleanup?.catch(() => undefined)
    }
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
    this.idleRelease.dispose()
    this.closePromise ??= this.closeAllEnvironments()
    return this.closePromise
  }

  /** Closes only the composition; the caller keeps its route identity, so a reopened lease resumes it. */
  private releaseIdleEnvironment(environmentId: string, token: symbol): void {
    void this.enqueue(environmentId, async () => {
      const record = this.hosts.get(environmentId)
      // Re-checked in the queue: a start or page that landed since the timer fired keeps the lease.
      if (
        this.closed ||
        !record ||
        record.cleanupPending ||
        !this.idleRelease.isDue(environmentId, token) ||
        !record.composition.isIdle()
      ) {
        return
      }
      this.idleRelease.cancel(environmentId)
      await this.closeEnvironmentRecord(
        environmentId,
        new Error('Browser client host released after hosting no pages')
      )
    }).catch(() => undefined)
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
