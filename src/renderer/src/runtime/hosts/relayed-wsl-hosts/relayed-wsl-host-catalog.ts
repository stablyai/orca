// Paired machines' own WSL hosts (runtime.client-relay.v1), as main lists them. Each is a host this
// window loads catalogs from and opens terminals on, through the machine it runs on.
import type { RelayedWslMachinesListed } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type {
  RelayedWslHostMachine,
  RelayedWslHostView
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  loadableRelayedWslHostIds,
  relayedWslContactEpoch,
  forgetRelayedWslMachineContact,
  relayedWslHostOf,
  setRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  syncRelayedWslHostStatuses,
  type RelayedWslHostStatusStore
} from './relayed-wsl-host-statuses'

export { loadableRelayedWslHostIds } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'

type HostRead = Promise<readonly RelayedWslHostView[]>

/** Per paired machine, so one machine's failed list keeps what was last read there. Concurrent
 *  refreshes (every all-host catalog load asks) share one list. */
export class RelayedWslHostCatalog {
  private byMachine = new Map<string, readonly RelayedWslHostView[]>()
  private inflight = new Map<string | undefined, HostRead>()
  private trailing = new Map<string | undefined, HostRead>()
  private sequence = 0
  private lastFull = 0
  private lastPartial = new Map<string, number>()
  // Per removed machine, the last read sent before its removal: none of those may bring it back.
  private forgottenAt = new Map<string, number>()

  constructor(
    private readonly list: (machineId?: string) => Promise<RelayedWslHostMachine[] | undefined>,
    private readonly publish: (
      views: readonly RelayedWslHostView[],
      answeredMachineIds: readonly string[],
      listed?: RelayedWslMachinesListed,
      machineId?: string,
      fresh?: boolean
    ) => void
  ) {}

  refresh(machineId?: string, fresh = false): HostRead {
    const current = this.inflight.get(machineId)
    if (current) {
      return current
    }
    const read: HostRead = this.load(machineId, fresh).finally(() => {
      // A machine's removal may have dropped this read already, and a newer one taken its place.
      if (this.inflight.get(machineId) === read) {
        this.inflight.delete(machineId)
      }
    })
    this.inflight.set(machineId, read)
    return read
  }

  /** Coalesce bursts per machine without waiting for other machines or a full read. */
  refreshFresh(machineId?: string): HostRead {
    const current = this.inflight.get(machineId)
    if (!current) {
      return this.refresh(machineId, true)
    }
    const queued = this.trailing.get(machineId)
    if (queued) {
      return queued
    }
    const read = current
      .catch(() => undefined)
      .then(() => {
        this.trailing.delete(machineId)
        return this.refresh(machineId, true)
      })
    this.trailing.set(machineId, read)
    return read
  }

  /** A paired machine was removed: its hosts go now, so no section or status of theirs outlives it,
   *  and a list read already out (sent while it was paired) can't bring them back. */
  forget(machineId: string): void {
    this.forgottenAt.set(machineId, this.sequence)
    this.lastPartial.delete(machineId)
    // A full read already out would show nothing of it once paired again: a refresh after this
    // sends a new one instead of joining it. Its own read stays shared: a fresh relist queues
    // behind it, and an answer from it is ignored (see load).
    this.inflight.delete(undefined)
    if (this.byMachine.delete(machineId)) {
      // Its machine's id, so publishing reads no other machine's host statuses.
      this.publish(
        [...this.byMachine.values()].flat(),
        [...this.byMachine.keys()],
        undefined,
        machineId
      )
    }
  }

  private async load(machineId: string | undefined, fresh: boolean): HostRead {
    const sequence = ++this.sequence
    let machines: RelayedWslHostMachine[] | undefined
    const readStartedAt = relayedWslContactEpoch()
    try {
      machines = await this.list(machineId)
    } catch (err) {
      console.warn('Failed to list paired machines’ WSL hosts:', err)
    }
    // A full read and a notice can finish in either order. Keep the newer answer for each machine.
    if (machines) {
      machines = machines.filter(
        (row) => sequence > (this.forgottenAt.get(row.pairedEnvironmentId) ?? 0)
      )
      if (machineId === undefined) {
        // Full reads overlap only when a removal dropped the older one: the newer answer stands.
        if (sequence < this.lastFull) {
          return [...this.byMachine.values()].flat()
        }
        this.lastFull = sequence
        for (const [id, read] of this.lastPartial) {
          if (read < sequence) {
            this.lastPartial.delete(id)
          }
        }
        machines = machines.filter((row) => !this.lastPartial.has(row.pairedEnvironmentId))
        const listedIds = new Set(machines.map((row) => row.pairedEnvironmentId))
        for (const id of this.byMachine.keys()) {
          if (!listedIds.has(id) && !this.lastPartial.has(id)) {
            this.byMachine.delete(id)
          }
        }
      } else {
        // A read sent before its machine's removal says nothing of it once paired again.
        if (sequence < this.lastFull || sequence <= (this.forgottenAt.get(machineId) ?? 0)) {
          return [...this.byMachine.values()].flat()
        }
        if (machines.length === 0) {
          this.byMachine.delete(machineId)
        }
        if (machines[0]?.hosts !== null) {
          this.lastPartial.set(machineId, sequence)
        }
      }
      for (const { pairedEnvironmentId, hosts } of machines) {
        if (hosts) {
          this.byMachine.set(pairedEnvironmentId, hosts)
        }
      }
    }
    const views = [...this.byMachine.values()].flat()
    // Verified with the list it answered, never before it: the list from before the outage must
    // not be followed for even one pass (a stream, a project refresh) once its machine verifies.
    const listed = machines && {
      machineIds: machines.flatMap((machine) =>
        machine.hosts ? [machine.pairedEnvironmentId] : []
      ),
      readStartedAt
    }
    this.publish(views, [...this.byMachine.keys()], listed, machineId, fresh)
    return views
  }
}

/** Which paired machines vouch for the relay changed by gaining one: their hosts were not listed
 *  by a load that ran before they verified, so the catalogs load again. */
export class RelayVouchWatch {
  private vouched: ReadonlySet<string> = new Set()

  gained(next: ReadonlySet<string>): boolean {
    const gained = [...next].some((id) => !this.vouched.has(id))
    this.vouched = next
    return gained
  }
}

let statusStore: RelayedWslHostStatusStore | null = null

/** Where each listed host's status goes; set once at startup (relayed-wsl-host-status-install.ts). */
export function setRelayedWslHostStatusStore(store: RelayedWslHostStatusStore | null): void {
  statusStore = store
}

const catalog = new RelayedWslHostCatalog(
  async (machineId) => await window.api.runtimeEnvironments.listRelayedWslHosts?.(machineId),
  (views, answeredMachineIds, listed, machineId, fresh) => {
    setRelayedWslHosts(views, answeredMachineIds, listed)
    forgetChangedListings(views)
    if (statusStore) {
      void syncRelayedWslHostStatuses(views, statusStore, undefined, { machineId, fresh })
    }
  }
)

export function refreshRelayedWslHosts(): Promise<readonly RelayedWslHostView[]> {
  return catalog.refresh()
}

/** Paired machines just removed from this window's list: their WSL hosts go with them. */
export function forgetRelayedWslMachines(machineIds: readonly string[]): void {
  for (const machineId of machineIds) {
    catalog.forget(machineId)
  }
  forgetRelayedWslMachineContact(machineIds)
}

/** A list read started after this call, never one already out (e.g. sent while a machine was away). */
export function refreshRelayedWslHostsFresh(
  machineId?: string
): Promise<readonly RelayedWslHostView[]> {
  return catalog.refreshFresh(machineId)
}

// The listing each host was last re-read for. Every read publishes a new list, so the key is what
// the machine says of the host: one still listing a down host as ready costs one re-read, not one
// per refused call. A different listing (stopped, then ready again) re-arms it.
// Kept per reason: an automatic call refused while the host slept must not use up the re-read a
// person's wake needs once it answers.
type RelistReason = 'refusal' | 'wake'
const relistedListing = new Map<string, string>()
const relistKey = (reason: RelistReason, environmentId: string): string =>
  `${reason}|${environmentId}`

function forgetChangedListings(views: readonly RelayedWslHostView[]): void {
  const byId = new Map(views.map((view) => [view.environmentId, JSON.stringify(view)]))
  for (const [key, listing] of relistedListing) {
    if (byId.get(key.slice(key.indexOf('|') + 1)) !== listing) {
      relistedListing.delete(key)
    }
  }
}

/** A relayed host its connected machine just refused while it is still listed as ready (it stopped
 *  since): read the list again so every surface shows the machine's reason, once per listing. */
export function relistRelayedWslHostAfterRefusal(
  environmentId: string
): Promise<readonly RelayedWslHostView[]> | null {
  const view = relayedWslHostOf(toRuntimeExecutionHostId(environmentId))
  return view && loadableRelayedWslHostIds([view]).length > 0 ? relistOnce(view, 'refusal') : null
}

/** A person's call just answered on a host its machine listed as stopped idle, so the call woke
 *  it: read the list again, once per listing, so its streams and bots follow it awake. */
export function relistRelayedWslHostAfterWake(
  environmentId: string
): Promise<readonly RelayedWslHostView[]> | null {
  const view = relayedWslHostOf(toRuntimeExecutionHostId(environmentId))
  return view?.idle ? relistOnce(view, 'wake') : null
}

function relistOnce(
  view: RelayedWslHostView,
  reason: RelistReason
): Promise<readonly RelayedWslHostView[]> | null {
  const { environmentId } = view
  // Why: nothing to re-read while the machine is out of contact; its list answers null then, and
  // its contact coming back reads it again (relayed-wsl-host-contact-watch.ts).
  if (!statusStore?.machineConnected(view.pairedEnvironmentId)) {
    return null
  }
  const listing = JSON.stringify(view)
  const key = relistKey(reason, environmentId)
  if (relistedListing.get(key) === listing) {
    return null
  }
  relistedListing.set(key, listing)
  return catalog.refreshFresh()
}
