// Tracks retired and stopping shared ACP servers per launch key until real root exit is proven.
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpSharedServerRetireScope } from '../launch/acp-launch-contract'
import {
  matchesSharedServerRetireIdentity,
  type AcpSharedServerSpec
} from './acp-shared-server-key'
import type { AcpSharedServer } from './acp-shared-server'
import { awaitWithAbort } from './acp-shared-server-process'

export type ActiveSharedServerOpen = {
  accountKey: string | undefined
  hasLoginRevision: boolean
  refreshing: boolean
  retired: boolean
}

export class AcpSharedServerRetirementGuard {
  private readonly retired = new Set<AcpSharedServer>()
  private readonly draining = new Set<AcpSharedServer>()
  private readonly failedStops = new Set<AcpSharedServer>()
  private readonly retiredWaiters = new Map<AcpSharedServer, Set<() => void>>()
  private readonly stopping = new Map<AcpSharedServer, Promise<boolean>>()
  private readonly activeOpens = new Set<ActiveSharedServerOpen>()

  beginOpen(accountKey: string | undefined, hasLoginRevision: boolean): ActiveSharedServerOpen {
    const open: ActiveSharedServerOpen = {
      accountKey,
      hasLoginRevision,
      refreshing: false,
      retired: false
    }
    this.activeOpens.add(open)
    return open
  }

  endOpen(open: ActiveSharedServerOpen): void {
    this.activeOpens.delete(open)
  }

  resetOpen(
    open: ActiveSharedServerOpen,
    accountKey: string | undefined,
    hasLoginRevision: boolean,
    refreshing = false
  ): void {
    open.accountKey = accountKey
    open.hasLoginRevision = hasLoginRevision
    open.refreshing = refreshing
    open.retired = false
  }

  setOpenIdentity(
    open: ActiveSharedServerOpen,
    accountKey: string | undefined,
    hasLoginRevision: boolean
  ): void {
    open.accountKey = accountKey
    open.hasLoginRevision = hasLoginRevision
    open.refreshing = false
  }

  recordRetire(scope: AcpSharedServerRetireScope): void {
    for (const open of this.activeOpens) {
      if (
        !open.retired &&
        (open.refreshing ||
          matchesSharedServerRetireIdentity(open.accountKey, open.hasLoginRevision, scope))
      ) {
        open.retired = true
      }
    }
  }

  /** Refreshes `accountKey` on retry, repeating if another retirement lands mid-refresh. */
  async refreshOpenAccount(
    open: ActiveSharedServerOpen,
    accountKey: string | undefined,
    readLoginRevision: () => number | undefined,
    refreshAccountKey: (() => Promise<string | undefined>) | undefined,
    assertOpen: () => void,
    signal?: AbortSignal
  ): Promise<string | undefined> {
    if (!refreshAccountKey) {
      this.resetOpen(open, accountKey, readLoginRevision() !== undefined)
      return accountKey
    }
    let next = accountKey
    for (;;) {
      this.resetOpen(open, next, readLoginRevision() !== undefined, true)
      next = await awaitWithAbort(refreshAccountKey(), signal)
      assertOpen()
      if (!open.retired) {
        this.setOpenIdentity(open, next, readLoginRevision() !== undefined)
        return next
      }
    }
  }

  markRetired(server: AcpSharedServer): void {
    if (!server.exited) {
      this.retired.add(server)
    }
  }

  /** Tracks a retired server with live siblings without blocking new same-key opens. */
  markDraining(server: AcpSharedServer): void {
    if (!server.exited) {
      this.retired.delete(server)
      this.failedStops.delete(server)
      this.draining.add(server)
      this.wakeWaiters(server)
    }
  }

  /** Upgrades matching guard-retired servers that still have live siblings to draining and wakes waiters. */
  drainMatching(predicate: (spec: AcpSharedServerSpec) => boolean, authRetired = false): void {
    for (const server of [...this.retired, ...this.draining]) {
      if (predicate(server.spec) && !server.closed && server.hasActiveLeases) {
        server.drain(true, authRetired)
      }
    }
    this.wakeMatching(predicate)
  }

  isDraining(server: AcpSharedServer): boolean {
    return this.draining.has(server)
  }

  trackStopping(server: AcpSharedServer, done: Promise<boolean>): void {
    if (this.draining.has(server)) {
      void done
        .catch(() => false)
        .then((exited) => {
          this.draining.delete(server)
          if (!exited && !server.exited) {
            this.retired.add(server)
            this.failedStops.add(server)
            this.wakeWaiters(server)
          }
        })
      return
    }
    this.markRetired(server)
    this.failedStops.delete(server)
    const settled = done.catch(() => false)
    this.stopping.set(server, settled)
    void settled.then((exited) => {
      if (this.stopping.get(server) === settled) {
        this.stopping.delete(server)
      }
      if (exited || server.exited) {
        this.retired.delete(server)
        this.failedStops.delete(server)
      } else {
        this.failedStops.add(server)
      }
      this.wakeWaiters(server)
    })
  }

  clearExited(server: AcpSharedServer): void {
    this.retired.delete(server)
    this.draining.delete(server)
    this.failedStops.delete(server)
    this.stopping.delete(server)
    this.wakeWaiters(server)
  }

  hasLiveForKey(key: string): boolean {
    return (
      [...this.stopping.keys()].some((s) => s.spec.key === key && !s.exited) ||
      [...this.retired].some((s) => s.spec.key === key && !s.exited)
    )
  }

  allGuarded(): AcpSharedServer[] {
    return [...new Set([...this.retired, ...this.draining, ...this.stopping.keys()])]
  }

  wakeAll(): void {
    for (const server of Array.from(this.retiredWaiters.keys())) {
      this.wakeWaiters(server)
    }
  }

  wakeMatching(predicate: (spec: AcpSharedServerSpec) => boolean): void {
    for (const server of Array.from(this.retiredWaiters.keys())) {
      if (predicate(server.spec)) {
        this.wakeWaiters(server)
      }
    }
  }

  /** Returns true when it waited for at least one guarded server so callers refresh their launch spec. */
  async awaitForKey(
    key: string,
    isPoolClosed: () => boolean,
    assertOpen: () => void,
    signal?: AbortSignal
  ): Promise<boolean> {
    let waited = false
    for (;;) {
      const stoppingForKey = [...this.stopping.entries()].filter(
        ([server]) => server.spec.key === key && !server.exited
      )
      if (stoppingForKey.length > 0) {
        waited = true
        for (const [server, done] of stoppingForKey) {
          await awaitWithAbort(
            done.catch(() => false),
            signal
          )
          assertOpen()
          if (!server.exited) {
            const retried = await awaitWithAbort(
              server.close().catch(() => false),
              signal
            )
            assertOpen()
            if (!retried && !server.exited) {
              this.failedStops.add(server)
              throw new Error(
                `previous shared ACP server for ${server.spec.launch.command} did not exit`
              )
            }
          }
          this.clearExited(server)
        }
        continue
      }
      const retiredForKey = [...this.retired].filter(
        (server) => server.spec.key === key && !server.exited
      )
      if (retiredForKey.length === 0) {
        return waited
      }
      waited = true
      for (const server of retiredForKey) {
        if (!this.retired.has(server)) {
          continue
        }
        if (!server.hasActiveLeases || this.failedStops.has(server)) {
          this.failedStops.delete(server)
          const exited = await awaitWithAbort(
            server.close().catch(() => false),
            signal
          )
          assertOpen()
          if (!exited && !server.exited) {
            this.failedStops.add(server)
            throw new Error(
              `previous retired ACP server for ${server.spec.launch.command} did not exit`
            )
          }
          this.clearExited(server)
          continue
        }
        await this.waitForServerChange(server, isPoolClosed, signal)
        assertOpen()
        return true
      }
    }
  }

  private waitForServerChange(
    server: AcpSharedServer,
    isPoolClosed: () => boolean,
    signal?: AbortSignal
  ): Promise<void> {
    if (
      !this.retired.has(server) ||
      server.exited ||
      !server.hasActiveLeases ||
      this.failedStops.has(server) ||
      isPoolClosed()
    ) {
      return Promise.resolve()
    }
    if (signal?.aborted) {
      return Promise.reject(new AcpConnectionClosedError('ACP shared server open aborted'))
    }
    return new Promise<void>((resolve, reject) => {
      let waiters = this.retiredWaiters.get(server)
      if (!waiters) {
        waiters = new Set()
        this.retiredWaiters.set(server, waiters)
      }
      const cleanup = (): void => {
        signal?.removeEventListener('abort', onAbort)
        waiters.delete(onWake)
        if (waiters.size === 0) {
          this.retiredWaiters.delete(server)
        }
      }
      const onWake = (): void => {
        cleanup()
        resolve()
      }
      const onAbort = (): void => {
        cleanup()
        reject(new AcpConnectionClosedError('ACP shared server open aborted'))
      }
      waiters.add(onWake)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  private wakeWaiters(server: AcpSharedServer): void {
    const waiters = this.retiredWaiters.get(server)
    if (!waiters) {
      return
    }
    this.retiredWaiters.delete(server)
    for (const wake of waiters) {
      wake()
    }
  }
}
