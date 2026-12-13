// Wake on a host its paired machine stopped idle: nothing automatic reads such a host, so a person
// asks for it here (or opens one of its workspaces). Its machine wakes it for this call alone.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { relayedWslHostOf } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { refreshRelayedWslHostsFresh } from './relayed-wsl-host-catalog'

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

// Inside a relayed open's 27 s budget: the wake itself already waited for the host, so this only
// bounds one list read through its machine.
const RELIST_AFTER_WAKE_TIMEOUT_MS = 15_000

/** A person's act (New Terminal, a host command, a resume) on a host its machine stopped idle:
 *  wake it, then read its machine's list again so the act's own check sees it awake. False only
 *  when the wake failed (already told). A host still listed idle after the read is left to the
 *  caller's check, which refuses it as asleep: the idle verdict is never skipped. */
export async function wakeIdleRelayedWslHostForUserAct(environmentId: string): Promise<boolean> {
  const view = relayedWslHostOf(toRuntimeExecutionHostId(environmentId))
  if (!view?.idle) {
    return true
  }
  if (!(await wakeRelayedWslHost(view))) {
    return false
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    refreshRelayedWslHostsFresh(view.pairedEnvironmentId).catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, RELIST_AFTER_WAKE_TIMEOUT_MS)
    })
  ]).finally(() => clearTimeout(timer))
  return true
}
