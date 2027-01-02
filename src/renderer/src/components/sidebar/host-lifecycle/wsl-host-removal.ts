import { toast } from 'sonner'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { WslHostServerStop } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { runEnclosingWorktreeRemoval } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import { workspaceOwnerHostId } from '@/lib/workspace/ownership/workspace-row-owner-host'
import {
  dismissWslHostRefusalUnlessKept,
  wslHostRefusalToast
} from '@/runtime/hosts/wsl/wsl-host-refusal-toast'
import { wslHostStopReasonMessage } from '@/runtime/hosts/wsl/wsl-host-failure-text'

type WslHostRemovalOutcome = {
  /** Its server may still run, so the host stays listed for another try. */
  kept: boolean
  /** A message already said how the removal ended. */
  told: boolean
}

/** Stop terminals/server, remove records and refresh hosts; report anything still running that keeps the distro alive. */
async function removeWslHostImpl(environmentId: string): Promise<WslHostRemovalOutcome> {
  const api = window.api.runtimeEnvironments?.wslHosts
  if (!api) {
    throw new Error(
      translate(
        'auto.components.sidebar.wslHostRemoval.unavailable',
        'WSL hosts are not available on this computer.'
      )
    )
  }
  const serverStop = await api.remove({ environmentId })
  dismissWslHostRefusalUnlessKept(environmentId, serverStop)
  const state = useAppStore.getState()
  // Clear activation so the removed host stops receiving workspace calls, though its records remain listed.
  if (
    state.activeWorktreeId &&
    workspaceOwnerHostId(state, state.activeWorktreeId) === toRuntimeExecutionHostId(environmentId)
  ) {
    state.setActiveWorktree(null)
  }
  state.setRuntimeEnvironments(await window.api.runtimeEnvironments.list())
  return {
    kept: !serverStop.stopped && serverStop.kept === true,
    told: warnWslHostServerStop(environmentId, serverStop)
  }
}

/** Says what a WSL host's Remove left behind; true when it warned. Shared by every Remove entry. */
export function warnWslHostServerStop(
  environmentId: string,
  serverStop: WslHostServerStop | undefined
): boolean {
  if (serverStop?.stopped === true && serverStop.keptForOtherDesktops?.length) {
    // Another Orca on this computer shares the server, so only this Orca let go of it.
    // Several unnamed peers all read "another Orca"; say it once.
    const names = [...new Set(serverStop.keptForOtherDesktops)].join(', ')
    toast.info(
      translate(
        'auto.components.sidebar.wslHostRemoval.keptForOthers',
        'Removed from this Orca. The host keeps running for {{value0}}.',
        { value0: names }
      )
    )
    return true
  }
  if (serverStop?.stopped !== false) {
    return false
  }
  if (serverStop.forgotten) {
    // #49180: a repeated Remove (or forget) dropped a host whose server Orca couldn't stop.
    toast.warning(
      translate(
        'auto.components.sidebar.wslHostRemoval.forgotten',
        'Removed the host from Orca without stopping its server, which may still be running in the distro: {{value0}}',
        { value0: wslHostStopReasonMessage(serverStop) }
      ),
      { duration: Infinity }
    )
    return true
  }
  if (serverStop.kept && serverStop.reasonCode === 'removeChatsRunning') {
    // Its own words: removing again never drops a host whose chat still runs.
    toast.warning(wslHostStopReasonMessage(serverStop), wslHostRefusalToast(environmentId))
    return true
  }
  if (serverStop.kept) {
    // A stop Orca couldn't prove keeps the host listed, so Remove can retry it.
    toast.warning(
      translate(
        'auto.components.sidebar.wslHostRemoval.pending',
        'Orca didn’t remove the host yet: {{value0}} Remove it again to retry; if Orca still can’t stop its server, it removes the host anyway. Or connect it to keep it.',
        { value0: wslHostStopReasonMessage(serverStop) }
      ),
      wslHostRefusalToast(environmentId)
    )
    return true
  }
  // Why it stays up: it names what still runs in the distro, which the user has to act on.
  toast.warning(
    translate(
      'auto.components.sidebar.wslHostRemoval.partial',
      'The host was removed, but something in the distro is still running: {{value0}}',
      { value0: wslHostStopReasonMessage(serverStop) }
    ),
    { duration: Infinity }
  )
  return true
}

export async function removeWslHost(environmentId: string): Promise<WslHostRemovalOutcome> {
  return runEnclosingWorktreeRemoval({ hostId: toRuntimeExecutionHostId(environmentId) }, () =>
    removeWslHostImpl(environmentId)
  )
}
