// A paired machine's own WSL host, reached through that machine: what the machine lists for it
// decides whether a launch can reach it, and the host's own relayed status names its facts.
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { relayedWslHostOf } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostPlatformFact } from './execution-host-platform-fact'

/** Null for every host that is not a relayed WSL host. */
export function relayedWslHostPlatformFact(
  environmentId: string,
  status: RuntimeStatus | null
): ExecutionHostPlatformFact | null {
  if (!parseRelayedWslHostEnvironmentId(environmentId)) {
    return null
  }
  // Why: what its machine lists decides first, so a launch never fails later on the relay.
  const view = relayedWslHostOf(toRuntimeExecutionHostId(environmentId))
  const machine = view?.pairedName ?? ''
  if (view?.needsUpdate) {
    const reason = translate(
      'auto.lib.executionHostFacts.relayedWslHostNeedsUpdate',
      'Update Orca in this WSL host on {{machine}} to launch agents on it from here.',
      { machine }
    )
    return { kind: 'withheld', reason, recovery: 'updateServer', recoveryMessage: reason }
  }
  if (view?.stopped) {
    const reason = translate(
      'auto.lib.executionHostFacts.relayedWslHostStopped',
      'This WSL host is stopped. Start it in Orca on {{machine}}, then try again.',
      { machine }
    )
    return { kind: 'withheld', reason, recovery: 'reconnectServer', recoveryMessage: reason }
  }
  if (view && view.relay !== 'ready') {
    const reason = translate(
      'auto.lib.executionHostFacts.relayedWslHostUnreachable',
      '{{machine}} cannot reach this WSL host right now. Reconnect to {{machine}} and try again.',
      { machine }
    )
    return { kind: 'withheld', reason, recovery: 'reconnectServer', recoveryMessage: reason }
  }
  // Why: before its relayed status arrives, its id alone says it is a Linux distro.
  return { kind: 'known', platform: status?.hostPlatform ?? 'linux', hostKind: 'runtime' }
}
