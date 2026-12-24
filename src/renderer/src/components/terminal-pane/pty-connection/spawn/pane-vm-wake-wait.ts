// Holds a pane's start its sleeping recipe VM refused until the VM's server answers this window.

import { useAppStore } from '@/store/index'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  appliedLayoutFrameEpoch,
  watchLayoutFrames
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

function resumeFailed(environmentId: string): boolean {
  return Object.values(useAppStore.getState().ephemeralVmRuntimesByWorkspaceId).some(
    (vm) => vm.runtimeEnvironmentId === environmentId && vm.status === 'resume_failed'
  )
}

/** Calls `done` once: true when the server answers after the refusal, whoever woke its VM; false
 *  when the wake fails, `endsAt` passes or the pane closes. */
export function waitForPaneVm(
  session: ConnectPanePtySession,
  environmentId: string,
  endsAt: number,
  done: (up: boolean) => void
): void {
  // Both may still describe the server as it was before the sleep.
  const refusedHost = readRuntimeHostStatusEntry(environmentId)
  const refusedEpoch = appliedLayoutFrameEpoch(environmentId)
  const hadFailed = resumeFailed(environmentId)
  let ended = false
  const finish = (up: boolean): void => {
    if (ended) {
      return
    }
    ended = true
    clearTimeout(timer)
    stops.forEach((stop) => stop())
    const index = session.waitTeardowns.indexOf(giveUp)
    if (index !== -1) {
      session.waitTeardowns.splice(index, 1)
    }
    done(up)
  }
  const giveUp = (): void => finish(false)
  const check = (): boolean => {
    const host = readRuntimeHostStatusEntry(environmentId)
    if (!host?.status || host === refusedHost) {
      return ended
    }
    const restarted = host.status.runtimeId !== lastVerifiedRuntimeStatus(refusedHost)?.runtimeId
    const epoch = appliedLayoutFrameEpoch(environmentId)
    // A restarted server counts its frames anew: a reply must not settle on the old boot's position.
    if (
      !restarted ||
      refusedEpoch === undefined ||
      (epoch !== undefined && epoch !== refusedEpoch)
    ) {
      finish(true)
    }
    return ended
  }
  const timer = setTimeout(giveUp, endsAt - Date.now())
  const stops = [
    appRuntimeStatusSubscriptions().subscribeEntry(environmentId, check),
    watchLayoutFrames(check, environmentId),
    subscribeAppStoreKeys(['ephemeralVmRuntimesByWorkspaceId'], () => {
      if (!hadFailed && resumeFailed(environmentId)) {
        giveUp()
      }
    })
  ]
  if (session.disposed) {
    giveUp()
  } else {
    session.waitTeardowns.push(giveUp)
  }
}
