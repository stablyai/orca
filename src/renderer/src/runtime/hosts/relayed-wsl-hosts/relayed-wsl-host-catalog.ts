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
  relayedWslHostOf,
  setRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  syncRelayedWslHostStatuses,
  type RelayedWslHostStatusStore
} from './relayed-wsl-host-statuses'

export { loadableRelayedWslHostIds } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'

/** Per paired machine, so one machine's failed list keeps what was last read there. Concurrent
 *  refreshes (every all-host catalog load asks) share one list. */
export class RelayedWslHostCatalog {
  private byMachine = new Map<string, readonly RelayedWslHostView[]>()
  private inflight: Promise<readonly RelayedWslHostView[]> | null = null
  private trailing: Promise<readonly RelayedWslHostView[]> | null = null

  constructor(
    private readonly list: () => Promise<RelayedWslHostMachine[] | undefined>,
    private readonly publish: (
      views: readonly RelayedWslHostView[],
      answeredMachineIds: readonly string[],
      listed?: RelayedWslMachinesListed
    ) => void
  ) {}

  refresh(): Promise<readonly RelayedWslHostView[]> {
    this.inflight ??= this.load().finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  /** Starts a list read after this call; if one is already running, queues one trailing read. */
  refreshFresh(): Promise<readonly RelayedWslHostView[]> {
    if (!this.inflight) {
      return this.refresh()
    }
    this.trailing ??= this.inflight
      .catch(() => undefined)
      .then(() => {
        this.trailing = null
        return this.refresh()
      })
    return this.trailing
  }

  private async load(): Promise<readonly RelayedWslHostView[]> {
    let machines: RelayedWslHostMachine[] | undefined
    const readStartedAt = relayedWslContactEpoch()
    try {
      machines = await this.list()
    } catch (err) {
      console.warn('Failed to list paired machines’ WSL hosts:', err)
    }
    if (machines) {
      // A machine no longer vouching is dropped; calls to it are refused in main either way.
      const next = new Map<string, readonly RelayedWslHostView[]>()
      for (const machine of machines) {
        const hosts = machine.hosts ?? this.byMachine.get(machine.pairedEnvironmentId)
        if (hosts) {
          next.set(machine.pairedEnvironmentId, hosts)
        }
      }
      this.byMachine = next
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
    this.publish(views, [...this.byMachine.keys()], listed)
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
  async () => await window.api.runtimeEnvironments.listRelayedWslHosts?.(),
  (views, answeredMachineIds, listed) => {
    setRelayedWslHosts(views, answeredMachineIds, listed)
    forgetChangedListings(views)
    if (statusStore) {
      void syncRelayedWslHostStatuses(views, statusStore)
    }
  }
)

export function refreshRelayedWslHosts(): Promise<readonly RelayedWslHostView[]> {
  return catalog.refresh()
}

/** A list read started after this call, never one already out (e.g. sent while a machine was away). */
export function refreshRelayedWslHostsFresh(): Promise<readonly RelayedWslHostView[]> {
  return catalog.refreshFresh()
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
