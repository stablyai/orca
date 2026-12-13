import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { selectStoppedWslDistro } from './wsl-host-stopped-status'
import { selectWslHostAwaitingUserConnect } from './wsl-host-awaiting-user-connect'
import { relayedWslHostOf } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { relayedWslHostAsleepMessage } from '../platform/relayed-wsl-host-platform-fact'

/** "<distro> is stopped", the same words the chat and terminal Start offers use. */
export function stoppedWslHostMessage(environmentId: string | null | undefined): string {
  // A relayed host's act fails here only when its wake did; it is asleep, not stopped.
  const relayed = environmentId ? relayedWslHostOf(toRuntimeExecutionHostId(environmentId)) : null
  if (relayed?.idle) {
    return relayedWslHostAsleepMessage(relayed)
  }
  return translate('components.native-chat.hostOutage.stopped', '{{distro}} is stopped', {
    distro: selectStoppedWslDistro(useAppStore.getState(), environmentId) ?? environmentId ?? ''
  })
}

const starting = new Map<string, Promise<boolean>>()

/**
 * Start is the user acting on the host, so it may boot the distro (E9); then the host reconnects.
 * One explicit connect: main hands it to the WSL host, which refuses a host whose Remove is pending
 * instead of keeping it (E11). Repeated clicks while it boots share one start.
 */
export function startWslHostAndReloadProjects(
  environmentId: string,
  /** `quiet`: the caller decides whether a failure is told (New bot waits on main first). */
  { quiet = false }: { quiet?: boolean } = {}
): Promise<boolean> {
  const pending = starting.get(environmentId)
  if (pending) {
    return pending
  }
  // Read now: a failed start can leave the host no longer "stopped". Main's own words can be a
  // probe's command line, so the toast names the distro and where its reason shows instead.
  const failure = translate(
    'components.native-chat.hostOutage.startFailed',
    'Couldn’t start {{distro}}. Check it in Settings → Remote Orca Servers.',
    { distro: useAppStore.getState().wslHostStatuses[environmentId]?.distro ?? environmentId }
  )
  const start = (async () => {
    try {
      // Why lazy: terminal creation imports this module, and most never start a host.
      const { connectRuntimeHostAndReloadProjects } =
        await import('@/components/status-bar/host-connections/runtime-environment-explicit-connect')
      return await connectRuntimeHostAndReloadProjects(environmentId, quiet ? null : failure)
    } catch {
      if (!quiet) {
        toast.error(failure)
      }
      return false
    }
  })().finally(() => starting.delete(environmentId))
  starting.set(environmentId, start)
  return start
}

/** A user act (New Terminal) on a stopped WSL host, or one waiting on the user's Connect while WSL
 *  hosts are off, starts or connects it first; a paired machine's relayed host it stopped idle is
 *  woken first. False when it did not. */
export async function startStoppedWslHostForUserAct(
  environmentId: string | null | undefined
): Promise<boolean> {
  if (environmentId && relayedWslHostOf(toRuntimeExecutionHostId(environmentId))?.idle) {
    // Why lazy: terminal creation imports this module, and most acts wake nothing.
    const { wakeIdleRelayedWslHostForUserAct } =
      await import('@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-wake')
    return await wakeIdleRelayedWslHostForUserAct(environmentId)
  }
  const state = useAppStore.getState()
  return environmentId &&
    (selectStoppedWslDistro(state, environmentId) ||
      selectWslHostAwaitingUserConnect(state, environmentId))
    ? startWslHostAndReloadProjects(environmentId)
    : true
}
