import { isWslHostIdleStopped } from './wsl-host-idle-stop'
import type { WslHostConnector, WslHostReachability } from './wsl-host-connector-contract'
import {
  wslHostHiddenFromPhoneMessage,
  wslHostStoppedForPhoneMessage,
  wslHostUnavailableForPhoneMessage,
  wslHostRunRefusal
} from './wsl-host-add-admission'
import {
  RelayedClientRefusal,
  type RelayedClientAudience
} from '../../../shared/remote-runtime/relay/relayed-client-audience'
import { focusReachability } from './wsl-host-focus-reachability'
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

/** A phone's call may wake a host Orca stopped idle; its status read only rarely (below).
 *  `no-boot`: this computer's CLI, which may reconnect one only while its distro runs. */
export type PhoneWake = 'never' | 'status' | 'call' | 'no-boot'
// Longer than the 5 min idle timeout, so a phone's status probes cannot keep a host awake.
const PHONE_STATUS_WAKE_INTERVAL_MS = 15 * 60_000

// Opened by a client on its own to follow a host, never because a person asked: like no method
// at all, they never wake an idle-stopped host (E9). A person's next call does. A client reopens
// its host-wide feeds the moment their host stops (QA: a status feed relaunched it every time).
const FOLLOWING_STREAMS: ReadonlySet<string> = new Set([
  'runtime.clientEvents.subscribe',
  'agentSession.subscribeStatus',
  'agentSession.subscribeAvailability',
  'agentSession.subscribeTurnCompletions'
])

/** What a relayed request opening `method` may do to an idle-stopped host. `background`: its
 *  client tagged it a poll (a catalog load, a status sync), so nobody asked for it (E9). */
export function phoneWakeFor(method: string | undefined, background = false): PhoneWake {
  // No method (a grant resync) is nobody asking, so it never wakes.
  if (method === undefined || background || FOLLOWING_STREAMS.has(method)) {
    return 'never'
  }
  return method === 'status.get' ? 'status' : 'call'
}

/** What a paired phone may know of a host: `stopped` only once a stop was confirmed. */
export type WslHostPhoneReach = 'hidden' | 'ready' | 'stopped' | 'unavailable'

/** Never probes or starts the distro: the desktop's own last verdict. */
export function wslHostPhoneReach(host: {
  mayRun: boolean
  state: string | undefined
  confirmedStopped: boolean
}): WslHostPhoneReach {
  if (!host.mayRun) {
    return 'hidden'
  }
  if (host.state === 'distro-stopped' || host.confirmedStopped) {
    return 'stopped'
  }
  return host.state === 'ready' ? 'ready' : 'unavailable'
}

export function wslHostPhoneRefusal(
  reach: WslHostPhoneReach,
  distro: string,
  audience: RelayedClientAudience = 'phone'
): RelayedClientRefusal {
  // Rewordable: a grant sync's status read is shared by every client opening a link to the host.
  return new RelayedClientRefusal(
    'remote_runtime_unavailable',
    (worded) =>
      reach === 'stopped'
        ? wslHostStoppedForPhoneMessage(distro, worded)
        : reach === 'hidden'
          ? wslHostHiddenFromPhoneMessage(distro, worded)
          : wslHostUnavailableForPhoneMessage(distro, worded),
    audience
  )
}

type GateStatus = Pick<WslHostStatus, 'environmentId' | 'state'>
type GateRecord = Pick<WslHostDeploymentRecord, 'distro' | 'environmentId' | 'pendingStop'>

/** What a paired phone may reach through this desktop: a host that already runs, never a start. */
export class WslHostPhoneGate {
  // A stop a phone's check confirmed, tied to the host's own status at the check (undefined: none
  // yet). It holds only while that status is still the host's current one.
  private readonly confirmedStops = new Map<string, GateStatus | undefined>()
  private readonly statusWakes = new Map<string, number>()

  constructor(
    private readonly host: {
      statuses(): readonly GateStatus[]
      records(): readonly GateRecord[] | Promise<readonly GateRecord[]>
      connector: Pick<WslHostConnector, 'get' | 'reachability'>
      isEnabled: () => boolean
      hasServerFiles: () => boolean
      /** Wakes the host if Orca stopped it idle; false when it did not. */
      wakeIdleStopped?: (environmentId: string) => Promise<boolean>
      /** Reconnects a host whose distro runs but whose server is down; false when it may not. */
      reconnectRequested?: (environmentId: string, evenIdleStopped?: boolean) => Promise<boolean>
    }
  ) {}

  /** A paired phone's call: serve a host that already runs, never start its distro for it. */
  async requireRunningWithoutStart(
    environmentId: string,
    wake: PhoneWake = 'never',
    /** Who a refusal is worded for: a paired desktop/web client is not the phone. */
    audience: RelayedClientAudience = 'phone',
    /** Its client says a person asked. Only a claim, so it allows no more than a no-boot reconnect. */
    personAsked = false
  ): Promise<void> {
    const record = (await this.host.records()).find(
      (entry) => entry.environmentId === environmentId
    )
    if (wslHostRunRefusal(this.host) || !record || record.pendingStop) {
      this.confirmedStops.delete(environmentId)
      throw wslHostPhoneRefusal('hidden', record?.distro ?? environmentId, audience)
    }
    if (wake === 'call') {
      // A phone's own call proves someone is there: its next screen's status read may wake again.
      this.statusWakes.delete(environmentId)
    }
    if (isWslHostIdleStopped(environmentId)) {
      if (wake === 'no-boot' && (await this.host.reconnectRequested?.(environmentId, true))) {
        this.confirmedStops.delete(environmentId)
        return
      }
      if (this.mayWake(environmentId, wake) && (await this.host.wakeIdleStopped?.(environmentId))) {
        // Only a wake that worked uses up the status read's allowance.
        if (wake === 'status') {
          this.statusWakes.set(environmentId, Date.now())
        }
        this.confirmedStops.delete(environmentId)
        return
      }
      // Asleep on purpose: no probe either, as a dial runs wsl.exe in a distro meant to stop.
      throw wslHostPhoneRefusal('unavailable', record.distro, audience)
    }
    const before = this.statusOf(environmentId)
    // Why: no bridge in this process means nothing answers, so skip the running-list read.
    const reachability: WslHostReachability = await focusReachability(this.host.connector, record)
    if (reachability === 'available') {
      this.confirmedStops.delete(environmentId)
      return
    }
    if (
      reachability === 'unreachable' &&
      personAsked &&
      wake !== 'never' &&
      (await this.host.reconnectRequested?.(environmentId))
    ) {
      this.confirmedStops.delete(environmentId)
      return
    }
    const current = this.statusOf(environmentId)
    // Why: a read can be shared with one begun before a ready status, so it never outranks ready.
    if (reachability === 'stopped' && before?.state !== 'ready' && current === before) {
      this.confirmedStops.set(environmentId, before)
    }
    // The record was read above; only the status can have moved during the read.
    const reach = wslHostPhoneReach({
      mayRun: true,
      state: current?.state,
      confirmedStopped: this.isConfirmedStop(environmentId, current)
    })
    throw wslHostPhoneRefusal(reach, record.distro, audience)
  }

  /** A phone opening a screen reads status first, but status also backs its reconnect probes:
   *  that read may wake an idle-stopped host at most once per interval. */
  private mayWake(environmentId: string, wake: PhoneWake): boolean {
    if (wake !== 'status') {
      return wake === 'call'
    }
    const last = this.statusWakes.get(environmentId)
    return last === undefined || Date.now() - last >= PHONE_STATUS_WAKE_INTERVAL_MS
  }

  /** What a phone is told of this host; never probes or starts the distro. */
  async reach(environmentId: string): Promise<WslHostPhoneReach> {
    return (await this.reachAll()).get(environmentId) ?? 'hidden'
  }

  /** Every host's reach from one records read, for a list poll. */
  async reachAll(): Promise<ReadonlyMap<string, WslHostPhoneReach>> {
    const records = await this.host.records()
    const mayRun = wslHostRunRefusal(this.host) === null
    const statuses = new Map(this.host.statuses().map((status) => [status.environmentId, status]))
    const reaches = new Map<string, WslHostPhoneReach>()
    for (const record of records) {
      const status = statuses.get(record.environmentId)
      reaches.set(
        record.environmentId,
        wslHostPhoneReach({
          mayRun: mayRun && !record.pendingStop,
          // Orca's own idle stop is wakeable by a phone's call, so it lists as ready.
          state: isWslHostIdleStopped(record.environmentId) ? 'ready' : status?.state,
          confirmedStopped: this.isConfirmedStop(record.environmentId, status)
        })
      )
    }
    for (const environmentId of this.confirmedStops.keys()) {
      if (!reaches.has(environmentId)) {
        // Removed: its confirmation goes with it.
        this.confirmedStops.delete(environmentId)
      }
    }
    return reaches
  }

  // Identity compare: the status board hands back the very objects it stores, new ones per publish.
  private isConfirmedStop(environmentId: string, status: GateStatus | undefined): boolean {
    return (
      this.confirmedStops.has(environmentId) && this.confirmedStops.get(environmentId) === status
    )
  }

  private statusOf(environmentId: string): GateStatus | undefined {
    return this.host.statuses().find((status) => status.environmentId === environmentId)
  }
}
