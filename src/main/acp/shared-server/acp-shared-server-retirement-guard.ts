// Tracks retired and stopping shared ACP servers per launch key until real root exit is proven.
import type { AcpSharedServerRetireScope } from '../launch/acp-launch-contract'
import {
  matchesSharedServerRetireIdentity,
  type AcpSharedServerSpec
} from './acp-shared-server-key'
import type { AcpSharedServer } from './acp-shared-server'
import { awaitWithAbort } from './acp-shared-server-process'
import { waitForRetiredAcpServerChange } from './acp-shared-server-retirement-wait'

export type ActiveSharedServerOpen = {
  accountKey: string | undefined
  hasLoginRevision: boolean
  isolatedProfile: boolean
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

  beginOpen(
    accountKey: string | undefined,
    hasLoginRevision: boolean,
    isolatedProfile = false
  ): ActiveSharedServerOpen {
    const open: ActiveSharedServerOpen = {
      accountKey,
      hasLoginRevision,
      isolatedProfile,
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
    refreshing = false,
    isolatedProfile = open.isolatedProfile
  ): void {
    open.accountKey = accountKey
    open.hasLoginRevision = hasLoginRevision
    open.isolatedProfile = isolatedProfile
    open.refreshing = refreshing
    open.retired = false
  }

  setOpenIdentity(
    open: ActiveSharedServerOpen,
    accountKey: string | undefined,
    hasLoginRevision: boolean,
    isolatedProfile = open.isolatedProfile
  ): void {
    open.accountKey = accountKey
    open.hasLoginRevision = hasLoginRevision
    open.isolatedProfile = isolatedProfile
    open.refreshing = false
  }

  recordRetire(scope: AcpSharedServerRetireScope): void {
    for (const open of this.activeOpens) {
      if (
        !open.retired &&
        (open.refreshing ||
          matchesSharedServerRetireIdentity(
            open.accountKey,
            open.hasLoginRevision,
            scope,
            open.isolatedProfile
          ))
      ) {
        open.retired = true
      }
    }
  }

  /** Refreshes `accountKey` (and optional launch env/args) on retry, repeating if another retirement lands mid-refresh. */
  async refreshOpen<T extends { accountKey: string | undefined; isolatedProfile?: boolean }>(
    open: ActiveSharedServerOpen,
    current: T,
    readLoginRevision: () => number | undefined,
    refresh: (() => Promise<T>) | undefined,
    assertOpen: () => void,
    signal?: AbortSignal
  ): Promise<T> {
    if (!refresh) {
      this.resetOpen(
        open,
        current.accountKey,
        readLoginRevision() !== undefined,
        false,
        current.isolatedProfile ?? open.isolatedProfile
      )
      return current
    }
    let next = current
    for (;;) {
      this.resetOpen(
        open,
        next.accountKey,
        readLoginRevision() !== undefined,
        true,
        next.isolatedProfile ?? open.isolatedProfile
      )
      next = await awaitWithAbort(refresh(), signal)
      assertOpen()
      if (!open.retired) {
        this.setOpenIdentity(
          open,
          next.accountKey,
          readLoginRevision() !== undefined,
          next.isolatedProfile ?? open.isolatedProfile
        )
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
  drainMatching(predicate: (spec: AcpSharedServerSpec) => boolean): void {
    for (const server of Array.from(this.retired)) {
      if (predicate(server.spec) && !server.closed && server.hasActiveLeases) {
        server.drain(true)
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
        await waitForRetiredAcpServerChange(
          this.retired,
          this.failedStops,
          this.retiredWaiters,
          server,
          isPoolClosed,
          signal
        )
        assertOpen()
        return true
      }
    }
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
