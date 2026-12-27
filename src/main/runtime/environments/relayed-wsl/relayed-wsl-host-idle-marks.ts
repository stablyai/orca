// The relayed WSL hosts each paired machine last listed as stopped idle. A window call to one is
// sent idle-passive unless a person asked for it (`wake`), so a caller that forgot to tag its call
// can't wake the host: the machine's relay refuses such a call instead of waking the host.
import type { RelayedWslHostView } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  toRelayedWslHostEnvironmentId,
  type RelayedWslHostTarget
} from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

// Per paired machine: the environment ids of its hosts it listed idle.
const idleByMachine = new Map<string, Set<string>>()
const listedMachines = new Set<string>()

/** A machine's list answer replaces what it listed before; a failed read (null) keeps it. */
export function noteRelayedWslHostsListed(
  pairedEnvironmentId: string,
  hosts: readonly RelayedWslHostView[] | null
): void {
  if (hosts === null) {
    return
  }
  listedMachines.add(pairedEnvironmentId)
  const idle = new Set(hosts.filter((host) => host.idle).map((host) => host.environmentId))
  if (idle.size > 0) {
    idleByMachine.set(pairedEnvironmentId, idle)
  } else {
    idleByMachine.delete(pairedEnvironmentId)
  }
}

/** Drops the marks of machines no longer paired. */
export function forgetRelayedWslHostIdleMarksExcept(
  pairedEnvironmentIds: ReadonlySet<string>
): void {
  for (const id of new Set([...listedMachines, ...idleByMachine.keys()])) {
    if (!pairedEnvironmentIds.has(id)) {
      forgetRelayedWslHostIdleMarks(id)
    }
  }
}

/** Its socket closed: a host may stop unseen until the machine lists its hosts again. */
export function noteRelayedWslHostListOutdated(pairedEnvironmentId: string): void {
  listedMachines.delete(pairedEnvironmentId)
}

/** A paired machine was removed: what it listed idle goes with it. */
export function forgetRelayedWslHostIdleMarks(pairedEnvironmentId: string): void {
  idleByMachine.delete(pairedEnvironmentId)
  listedMachines.delete(pairedEnvironmentId)
}

export function isRelayedWslHostListedIdle(target: RelayedWslHostTarget): boolean {
  return (
    idleByMachine.get(target.pairedEnvironmentId)?.has(toRelayedWslHostEnvironmentId(target)) ===
    true
  )
}

/** Listed idle, or not listed since its socket last opened: a restored tab's own call must not wake it. */
export function mayRelayedWslHostBeIdle(target: RelayedWslHostTarget): boolean {
  return !listedMachines.has(target.pairedEnvironmentId) || isRelayedWslHostListedIdle(target)
}

/** The host itself answered, so it runs: its calls count as use again until it is listed idle. */
export function clearRelayedWslHostIdleMark(target: RelayedWslHostTarget): void {
  idleByMachine.get(target.pairedEnvironmentId)?.delete(toRelayedWslHostEnvironmentId(target))
}
