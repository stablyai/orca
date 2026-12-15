// Wake on a host its paired machine stopped idle: nothing automatic reads such a host, so a person
// asks for it here (or opens one of its workspaces). Its machine wakes it for this call alone.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'

const waking = new Map<string, Promise<boolean>>()

/** One person's call that wakes the host; its answer re-reads the host list, so its streams,
 *  workspaces and bots follow it awake. Repeated clicks share one wake. */
export function wakeRelayedWslHost(host: RelayedWslHostView): Promise<boolean> {
  const { environmentId } = host
  const pending = waking.get(environmentId)
  if (pending) {
    return pending
  }
  const wake = callRuntimeRpc({ kind: 'environment', environmentId }, 'ui.get', undefined, {
    wake: true,
    // A status read wakes a host only rarely; this call is the person's, so it always does.
    skipCompatibilityCheck: true,
    timeoutMs: 60_000
  })
    .then(() => true)
    .catch(() => {
      toast.error(
        translate(
          'hosts.relayedWsl.wakeFailed',
          'Couldn’t wake {{distro}} on {{machine}}. Check it in Orca on {{machine}}.',
          { distro: host.distro, machine: host.pairedName }
        )
      )
      return false
    })
    .finally(() => waking.delete(environmentId))
  waking.set(environmentId, wake)
  return wake
}
