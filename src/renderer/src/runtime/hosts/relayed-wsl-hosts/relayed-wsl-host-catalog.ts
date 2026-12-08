// Paired machines' own WSL hosts (runtime.client-relay.v1), as main lists them. Each is a host this
// window loads catalogs from and opens terminals on, through the machine it runs on.
import type {
  RelayedWslHostMachine,
  RelayedWslHostView
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'

/** Per paired machine, so one machine's failed list keeps what was last read there. Concurrent
 *  refreshes (every all-host catalog load asks) share one list. */
export class RelayedWslHostCatalog {
  private byMachine = new Map<string, readonly RelayedWslHostView[]>()
  private inflight: Promise<readonly RelayedWslHostView[]> | null = null

  constructor(
    private readonly list: () => Promise<RelayedWslHostMachine[] | undefined>,
    private readonly publish: (views: readonly RelayedWslHostView[]) => void
  ) {}

  refresh(): Promise<readonly RelayedWslHostView[]> {
    this.inflight ??= this.load().finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  private async load(): Promise<readonly RelayedWslHostView[]> {
    let machines: RelayedWslHostMachine[] | undefined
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
    this.publish(views)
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

const catalog = new RelayedWslHostCatalog(
  async () => await window.api.runtimeEnvironments.listRelayedWslHosts?.(),
  setRelayedWslHosts
)

export function refreshRelayedWslHosts(): Promise<readonly RelayedWslHostView[]> {
  return catalog.refresh()
}

/** The relayed hosts whose catalogs load now: a stopped or unrelayable one has none to read. */
export function loadableRelayedWslHostIds(hosts: readonly RelayedWslHostView[]): string[] {
  return hosts
    .filter((host) => host.relay === 'ready' && !host.stopped && !host.needsUpdate)
    .map((host) => host.environmentId)
}
