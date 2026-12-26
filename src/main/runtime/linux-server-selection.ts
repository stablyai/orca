import { evaluateBunAotStagedHelper } from '../../shared/runtime/bun-aot-rollout-policy'
import { ORCA_DISABLE_BUN_AOT_RUNTIME_ENV } from '../../shared/runtime/desktop-bun-aot-runtime'
import type { Store } from '../persistence/loading-store/store'
import { readInstallId } from '../telemetry/install-id'
import {
  bunAotRolloutBucket,
  getActiveBunAotRolloutPolicy
} from './bun-aot-rollout-policy-live-update'
import { getActiveStagedHelperPolicy } from './bun-aot-staged-rollout'

/**
 * Whether this install runs its SSH and WSL 2 Linux servers on Bun. `leave` also returns hosts to Node;
 * `off` does not, or two desktops in different rollout groups would keep restarting a shared host.
 */
export type LinuxServerSelection = 'on' | 'off' | 'leave'

let select: (() => LinuxServerSelection) | null = null
let selectTerminals: (() => LinuxServerSelection) | null = null
let selectGuestHelpers: (() => LinuxServerSelection) | null = null

export function linuxServerSelection(): LinuxServerSelection {
  return process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1' ? 'leave' : (select?.() ?? 'off')
}

/** The same choice for the terminals of a Bun server; only `leave` takes a host off it. */
export function linuxServerTerminalSelection(): LinuxServerSelection {
  return selectTerminals?.() ?? 'off'
}

/** The same choice for the relays Orca runs inside WSL distros. */
export function guestHelpersSelection(): LinuxServerSelection {
  return process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1'
    ? 'leave'
    : (selectGuestHelpers?.() ?? 'off')
}

export function startLinuxServerSelection(options: {
  store: Store
  userDataPath: string
  appVersion: string
  isAdmittedByRollout: () => boolean
}): void {
  const { store, userDataPath, appVersion } = options
  selectTerminals = () => {
    const settings = store.getSettings()
    const policy = getActiveStagedHelperPolicy()
    const optOut = settings.experimentalBunAotRuntimeOptOut === true
    if (optOut || policy?.helpers['linux-server-daemon']?.killSwitch === true) {
      return 'leave'
    }
    const { enabled } = evaluateBunAotStagedHelper({
      helper: 'linux-server-daemon',
      optIn: settings.experimentalBunAotRuntime === true,
      optOut,
      bucket: bunAotRolloutBucket(readInstallId(store)),
      policy
    })
    return enabled ? 'on' : 'off'
  }
  const selectOnSharedRollout = (
    helper: 'linux-server' | 'guest-helpers'
  ): LinuxServerSelection => {
    const settings = store.getSettings()
    const policy = getActiveStagedHelperPolicy()
    const optOut = settings.experimentalBunAotRuntimeOptOut === true
    if (
      optOut ||
      policy?.helpers[helper]?.killSwitch === true ||
      getActiveBunAotRolloutPolicy(userDataPath, appVersion)?.killSwitch === true
    ) {
      return 'leave'
    }
    const { enabled } = evaluateBunAotStagedHelper({
      helper,
      optIn: settings.experimentalBunAotRuntime === true,
      optOut,
      bucket: bunAotRolloutBucket(readInstallId(store)),
      policy
    })
    return enabled && options.isAdmittedByRollout() ? 'on' : 'off'
  }
  select = () => selectOnSharedRollout('linux-server')
  selectGuestHelpers = () => selectOnSharedRollout('guest-helpers')
}
