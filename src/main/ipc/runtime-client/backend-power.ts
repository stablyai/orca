import { app, powerMonitor } from 'electron'
import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_DRIVE_MOUNTED_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL
} from '#shared/backend/backend-control-lane'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type { BackendSupervisor } from '../../backend-desktop/backend-supervisor'
import {
  readDesktopAwayState,
  RECOVERY_WINDOW_MS,
  startDesktopPresenceSampling
} from '../../notifications/desktop-away-state'
import { onTeamFeatureBlockChanged } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { createBackendBackgroundRunHold } from '../../power/backend-background-run-hold'
import { holdDesktopForBackgroundRun } from '../../power/desktop-background-run-hold'
import { isKeepAwakeBlockedByTeam } from '../../power/keep-awake-team-policy'
import { readsHot } from '../../power/pr-refresh-ease-monitor'
import {
  getSystemPowerState,
  subscribeSystemPowerLifecycle
} from '../../power/system-power-lifecycle'
import { onMacDriveMounted } from './mac-drive-mounts'

export const backgroundRunAwake = createBackendBackgroundRunHold(holdDesktopForBackgroundRun)

export function forwardSystemPowerSignalsToBackend(
  backend: Pick<
    BackendSupervisor,
    'callRuntimeControl' | 'getConnectionState' | 'onConnectionStateChanged'
  >,
  isQuitting: () => boolean
): () => void {
  let connected = false
  let stopSampling: (() => void) | undefined
  let forcedAwayAt: number | undefined
  let last: unknown[] | undefined
  const notify = (channel: string, args: unknown[] = []): void => {
    if (!connected || isQuitting()) {
      return
    }
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel,
        senderId: 0,
        args
      })
      .catch(() => {
        if (last === args) {
          last = undefined
        }
      })
  }
  const sample = (): void => {
    if (!connected || isQuitting()) {
      return
    }
    const away =
      (forcedAwayAt !== undefined &&
        (getSystemPowerState() === 'suspended' ||
          performance.now() - forcedAwayAt < RECOVERY_WINDOW_MS)) ||
      readDesktopAwayState(
        powerMonitor,
        forcedAwayAt === undefined ? undefined : RECOVERY_WINDOW_MS / 1000
      )
    if (away === false) {
      forcedAwayAt = undefined
    }
    const args = [away, readsHot()]
    if (!last || args.some((value, i) => value !== last?.[i])) {
      last = args
      notify('system:presence', args)
    }
  }
  const forceAway = (): void => {
    forcedAwayAt = performance.now()
    sample()
  }
  const back = (): void => {
    forcedAwayAt = undefined
    sample()
  }
  const unlock = (): void => {
    back()
    notify(BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL)
    focus()
  }
  const unsubscribe = subscribeSystemPowerLifecycle({
    onSuspend: () => {
      forceAway()
      notify(BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL)
    },
    onResume: () => notify(BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL)
  })
  const stopMounts = onMacDriveMounted(() => notify(BACKEND_DRIVE_MOUNTED_NOTIFY_CHANNEL))
  const connectionChanged = (state: ReturnType<BackendSupervisor['getConnectionState']>): void => {
    connected = state.connected
    last = undefined
    if (!connected) {
      stopSampling?.()
      stopSampling = undefined
      backgroundRunAwake.disconnect()
      return
    }
    stopSampling ??= startDesktopPresenceSampling(sample)
    if (getSystemPowerState() === 'suspended') {
      notify(BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL)
    }
    sample()
  }
  backgroundRunAwake.setBlocked(isKeepAwakeBlockedByTeam())
  const stopPolicy = onTeamFeatureBlockChanged(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.keepAwake,
    backgroundRunAwake.setBlocked
  )
  const stopConnection = backend.onConnectionStateChanged(connectionChanged)
  connectionChanged(backend.getConnectionState())
  powerMonitor.on('lock-screen', forceAway)
  powerMonitor.on('resume', back)
  powerMonitor.on('unlock-screen', unlock)
  const focus = (): void => {
    // Focus overrides idle for PR refresh until the next sample.
    if (last?.[0] === true) {
      last = undefined
    }
  }
  app.on('browser-window-focus', focus)
  return () => {
    stopSampling?.()
    app.off('browser-window-focus', focus)
    powerMonitor.off('lock-screen', forceAway)
    powerMonitor.off('resume', back)
    powerMonitor.off('unlock-screen', unlock)
    unsubscribe()
    stopMounts()
    stopConnection()
    stopPolicy()
    backgroundRunAwake.disconnect()
  }
}
