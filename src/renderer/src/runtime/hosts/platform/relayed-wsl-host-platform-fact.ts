// A paired machine's own WSL host, reached through that machine: what the machine lists for it,
// and whether the machine itself is connected, decide whether a launch or terminal can reach it.
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { relayedWslHostsSnapshot } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  runtimeHostContactForEntry,
  type RuntimeHostContactUnverifiableReason
} from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { translate } from '@/i18n/i18n'
import {
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { ExecutionHostPlatformFact } from './execution-host-platform-fact'

type Withheld = Extract<ExecutionHostPlatformFact, { kind: 'withheld' }>

/** A machine check still in flight: its relayed hosts' verdict waits rather than saying offline. */
export const RELAYED_WSL_MACHINE_CONTACT_PENDING: ReadonlySet<RuntimeHostContactUnverifiableReason> =
  new Set(['checking', 'transport-connecting', 'never-asked'])

/** Why nothing can reach this relayed WSL host now; null when it can, or for any other host. */
export function relayedWslHostUnavailable(
  environmentId: string,
  statuses: RuntimeStatuses,
  /** What the machines last listed; a subscribed view passes the list it rendered from. */
  listed: ReadonlyMap<string, RelayedWslHostView> = relayedWslHostsSnapshot()
): Withheld | null {
  const target = parseRelayedWslHostEnvironmentId(environmentId)
  if (!target) {
    return null
  }
  const view = listed.get(environmentId)
  const machine =
    view?.pairedName ??
    translate('auto.lib.executionHostFacts.relayedWslHostMachine', 'the computer it runs on')
  const withheld = (reason: string, recovery: Withheld['recovery'], pending = false) => ({
    kind: 'withheld' as const,
    reason,
    recovery,
    recoveryMessage: reason,
    ...(pending ? { pending: true } : {})
  })
  // Why first: a machine that is down keeps its last list, which still says the host is ready.
  const contact = runtimeHostContactForEntry(
    runtimeHostStatusEntry(statuses, target.pairedEnvironmentId)
  )
  if (contact.verdict !== 'live') {
    const pending =
      contact.verdict === 'unverifiable' && RELAYED_WSL_MACHINE_CONTACT_PENDING.has(contact.reason)
    const reason = translate(
      'auto.lib.executionHostFacts.relayedWslHostMachineOffline',
      'Orca on {{machine}} isn’t connected. Reconnect to it, then try again.',
      { machine }
    )
    return withheld(reason, 'reconnectServer', pending)
  }
  if (view?.sshTargetId && view.needsUpdate) {
    const reason = translate(
      'hosts.relayedSsh.needsUpdate',
      'Orca on {{host}} is too old to open from here. Reconnect the host on {{machine}} to update it.',
      { machine, host: view.label }
    )
    return withheld(reason, 'updateServer')
  }
  if (view?.needsUpdate) {
    const reason = translate(
      'auto.lib.executionHostFacts.relayedWslHostNeedsUpdate',
      'Update Orca in this WSL host on {{machine}} to launch agents on it from here.',
      { machine }
    )
    return withheld(reason, 'updateServer')
  }
  if (view?.stopped) {
    const reason = translate(
      'auto.lib.executionHostFacts.relayedWslHostStopped',
      'This WSL host is stopped. Start it in Orca on {{machine}}, then try again.',
      { machine }
    )
    return withheld(reason, 'reconnectServer')
  }
  // Before relay: its machine lists a host it stopped idle as unrelayable, yet it only sleeps.
  // Still withheld, so nothing automatic reaches it; a person's act wakes it first.
  if (view?.idle) {
    return {
      ...withheld(relayedWslHostAsleepMessage(view), 'wakeHost'),
      wakeEnvironmentId: environmentId
    }
  }
  if (view?.sshTargetId && view.relay !== 'ready') {
    const reason = translate(
      'hosts.relayedSsh.unreachable',
      '{{machine}} can’t reach {{host}} right now. Connect it in SSH settings on {{machine}}, then try again.',
      { machine, host: view.label }
    )
    return withheld(reason, 'reconnectServer')
  }
  if (view && view.relay !== 'ready') {
    const reason = translate(
      'auto.lib.executionHostFacts.relayedWslHostUnreachable',
      '{{machine}} can’t reach this WSL host right now. If it’s stopped, start it in Orca on {{machine}}, then try again.',
      { machine }
    )
    return withheld(reason, 'reconnectServer')
  }
  return null
}

/** "<distro> on <machine> is asleep", for a relayed host its machine stopped idle. */
export function relayedWslHostAsleepMessage(
  view: Pick<RelayedWslHostView, 'distro' | 'pairedName'>
): string {
  return translate(
    'auto.lib.executionHostFacts.relayedWslHostAsleep',
    '{{distro}} on {{machine}} is asleep. Wake it to continue.',
    { distro: view.distro, machine: view.pairedName }
  )
}

/** Null for every host that is not a relayed WSL host. */
export function relayedWslHostPlatformFact(
  environmentId: string,
  status: RuntimeStatus | null,
  statuses: RuntimeStatuses
): ExecutionHostPlatformFact | null {
  const target = parseRelayedWslHostEnvironmentId(environmentId)
  if (!target) {
    return null
  }
  const unavailable = relayedWslHostUnavailable(environmentId, statuses)
  // An SSH host's OS and shell are its own to report, as any server's are.
  if (!unavailable && target.kind === 'ssh') {
    return null
  }
  // Why: before its relayed status arrives, a WSL host's id alone says it is a Linux distro.
  return (
    unavailable ?? {
      kind: 'known',
      platform: status?.hostPlatform ?? 'linux',
      hostKind: 'runtime'
    }
  )
}
