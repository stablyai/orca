// Holds a pane's start its sleeping recipe VM or idle-stopped host refused until that server answers this window.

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

export type PaneHostRefusal = Parameters<NonNullable<LayoutApplyHandlers['awaitHost']>>[1]

function resumeFailed(environmentId: string): boolean {
  return selectEphemeralVmHostLifecycles(useAppStore.getState()).some(
    (vm) => vm.runtimeEnvironmentId === environmentId && vm.status === 'resume_failed' && !vm.waking
  )
}

/** Calls `done` once: true when the server answers after the refusal, whoever woke it; false
 *  when a VM's wake fails, `endsAt` passes or the pane closes. It wakes nothing itself. */
function waitForPaneHost(
  session: Pick<ConnectPanePtySession, 'waitTeardowns' | 'disposed'>,
  environmentId: string,
  /** Null: until the pane closes. */
  endsAt: number | null,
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
  const timer = endsAt === null ? undefined : setTimeout(giveUp, endsAt - Date.now())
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

/** One pane start's waits for its host. A VM's share one limit, the host's own for a workspace open;
 *  a host stopped idle starts only when a person needs it, so that wait has none. */
export function paneHostWait(
  session: Pick<ConnectPanePtySession, 'waitTeardowns' | 'disposed'>,
  onWait: (waiting: boolean, refusal: PaneHostRefusal) => void
): NonNullable<LayoutApplyHandlers['awaitHost']> {
  let endsAt: number | undefined
  return (environmentId, refusal, done) => {
    const limit = refusal === 'vm-asleep' ? (endsAt ??= Date.now() + RECIPE_VM_OPEN_HOLD_MS) : null
    onWait(true, refusal)
    waitForPaneHost(session, environmentId, limit, (up) => {
      onWait(false, refusal)
      done(up)
    })
  }
}
