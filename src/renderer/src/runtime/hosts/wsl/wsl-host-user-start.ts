import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { selectStoppedWslDistro } from './wsl-host-stopped-status'
import { selectWslHostAwaitingUserConnect } from './wsl-host-awaiting-user-connect'
import { relayedWslHostOf } from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'

/** "<distro> is stopped", the same words the chat and terminal Start offers use. */
export function stoppedWslHostMessage(environmentId: string | null | undefined): string {
  return translate('components.native-chat.hostOutage.stopped', '{{distro}} is stopped', {
    distro: selectStoppedWslDistro(useAppStore.getState(), environmentId) ?? environmentId ?? ''
  })
}

/** Main's own words can be a probe's command line, so this names the distro and where its reason
 *  shows instead. */
export function wslHostStartFailedMessage(environmentId: string): string {
  const { wslHostStatuses, runtimeEnvironments } = useAppStore.getState()
  // A host not dialed yet has no status; its registration still names the distro.
  const host = runtimeEnvironments.find((entry) => entry.id === environmentId)
  const distro =
    wslHostStatuses[environmentId]?.distro ??
    (host && isWslHostRuntimeEnvironment(host) ? host.orcadDeployment.distro : environmentId)
  return translate(
    'components.native-chat.hostOutage.startFailed',
    'Couldn’t start {{distro}}. Check it in Settings → Remote Orca Servers.',
    { distro }
  )
}

const starting = new Map<string, Promise<boolean>>()
/** Starts asked for only by pane cards, which then say a failure themselves. */
const startedOnlyFromCards = new Set<string>()

/**
 * Start is the user acting on the host, so it may boot the distro; then the host reconnects.
 * One explicit connect: main hands it to the WSL host, which refuses a host whose Remove is pending
 * instead of keeping it. Repeated clicks while it boots share one start.
 */
export function startWslHostAndReloadProjects(
  environmentId: string,
  /** `quiet`: the caller decides whether a failure is told (New bot waits on main first). */
  { quiet = false, fromPaneCard = false }: { quiet?: boolean; fromPaneCard?: boolean } = {}
): Promise<boolean> {
  const pending = starting.get(environmentId)
  if (!fromPaneCard) {
    startedOnlyFromCards.delete(environmentId)
  } else if (!pending) {
    startedOnlyFromCards.add(environmentId)
  }
  if (pending) {
    return pending
  }
  // Read now: a failed start can leave the host no longer "stopped".
  const failure = wslHostStartFailedMessage(environmentId)
  const start = (async () => {
    try {
      // Why lazy: terminal creation imports this module, and most never start a host.
      const { connectRuntimeHostAndReloadProjects } =
        await import('@/runtime/hosts/connections/runtime-environment-explicit-connect')
      const { failedStartCardInView } = await import('./wsl-start-card-in-view')
      const toldByCard = (): boolean =>
        startedOnlyFromCards.has(environmentId) && failedStartCardInView(environmentId)
      return await connectRuntimeHostAndReloadProjects(environmentId, () =>
        quiet || toldByCard() ? null : failure
      )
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
 *  woken first. False when it did not. `quiet`: the caller tells a failed start itself. */
export async function startStoppedWslHostForUserAct(
  environmentId: string | null | undefined,
  { quiet = false }: { quiet?: boolean } = {}
): Promise<boolean> {
  if (environmentId && relayedWslHostOf(toRuntimeExecutionHostId(environmentId))?.idle) {
    // Why lazy: terminal creation imports this module, and most acts wake nothing.
    const { wakeIdleRelayedWslHostForUserAct } =
      await import('@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-wake')
    return (await wakeIdleRelayedWslHostForUserAct(environmentId, { quiet })) !== 'wake-failed'
  }
  const state = useAppStore.getState()
  return environmentId &&
    (selectStoppedWslDistro(state, environmentId) ||
      selectWslHostAwaitingUserConnect(state, environmentId))
    ? startWslHostAndReloadProjects(environmentId, { quiet })
    : true
}
