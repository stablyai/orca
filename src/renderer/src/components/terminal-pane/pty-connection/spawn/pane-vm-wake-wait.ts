// Holds a pane's start its sleeping recipe VM refused until the VM's server answers this window.

import { useAppStore } from '@/store/index'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectEphemeralVmHostLifecycles } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  appliedLayoutFrameEpoch,
  watchLayoutFrames
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { RECIPE_VM_OPEN_HOLD_MS } from '../../../../../../shared/remote-runtime/recipe-vm-wake'
import type { LayoutApplyHandlers } from '@/runtime/workspace-layout/commands/layout-apply-send'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

function resumeFailed(environmentId: string): boolean {
  return selectEphemeralVmHostLifecycles(useAppStore.getState()).some(
    (vm) => vm.runtimeEnvironmentId === environmentId && vm.status === 'resume_failed' && !vm.waking
  )
}

/** Calls `done` once: true when the server answers after the refusal, whoever woke its VM; false
 *  when the wake fails, `endsAt` passes or the pane closes. */
function waitForPaneVm(
  session: Pick<ConnectPanePtySession, 'waitTeardowns' | 'disposed'>,
  environmentId: string,
  endsAt: number,
  done: (up: boolean) => void
): void {
  // Both may still describe the server as it was before the sleep.
  const refusedHost = readRuntimeHostStatusEntry(environmentId)
  const refusedEpoch = appliedLayoutFrameEpoch(environmentId)
  let failed = resumeFailed(environmentId)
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
    subscribeAppStoreKeys(
      ['ephemeralVmRuntimesByWorkspaceId', 'wakingEphemeralVmWorkspaceIds'],
      () => {
        const hadFailed = failed
        failed = resumeFailed(environmentId)
        if (failed && !hadFailed) {
          giveUp()
        }
      }
    )
  ]
  if (session.disposed) {
    giveUp()
  } else {
    session.waitTeardowns.push(giveUp)
  }
}

/** One pane start's waits for its VM, under one limit: the host's own for a workspace open. */
export function paneVmWait(
  session: Pick<ConnectPanePtySession, 'waitTeardowns' | 'disposed'>,
  onWait: (waiting: boolean) => void = () => {}
): NonNullable<LayoutApplyHandlers['awaitVm']> {
  let endsAt: number | undefined
  return (environmentId, done) => {
    endsAt ??= Date.now() + RECIPE_VM_OPEN_HOLD_MS
    onWait(true)
    waitForPaneVm(session, environmentId, endsAt, (up) => {
      onWait(false)
      done(up)
    })
  }
}
