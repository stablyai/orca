import { evaluateBunAotStagedHelper } from '#shared/runtime/bun-aot-rollout-policy'
import { ORCA_DISABLE_BUN_AOT_RUNTIME_ENV } from '#shared/runtime/desktop-bun-aot-runtime'
import type { NodeRuntimeTarget } from '#shared/node-runtime/node-runtime-pin'
import type { Store } from '../persistence/loading-store/store'
import { readInstallId } from '../telemetry/install-id'
import {
  bunAotRolloutBucket,
  getActiveBunAotRolloutPolicy
} from './bun-aot-rollout-policy-live-update'
import { getActiveStagedHelperPolicy } from './bun-aot-staged-rollout'

/**
 * Whether this install runs its SSH and WSL 2 servers on Bun, Mac hosts included. `leave` also returns hosts to Node;
 * `off` does not, or two desktops in different rollout groups would keep restarting a shared host.
 */
export type LinuxServerSelection = 'on' | 'off' | 'leave'

type LinuxServerSwitch =
  | 'linux-server'
  | 'linux-server-arm64'
  | 'mac-server-arm64'
  | 'mac-server-x64'

let select: ((helper: LinuxServerSwitch) => LinuxServerSelection) | null = null
let selectTerminals: (() => LinuxServerSelection) | null = null

const switchFor = (target: NodeRuntimeTarget): LinuxServerSwitch =>
  target.startsWith('darwin-')
    ? target === 'darwin-arm64'
      ? 'mac-server-arm64'
      : 'mac-server-x64'
    : target.startsWith('linux-arm64')
      ? 'linux-server-arm64'
      : 'linux-server'

export function linuxServerSelection(target: NodeRuntimeTarget): LinuxServerSelection {
  return process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1'
    ? 'leave'
    : (select?.(switchFor(target)) ?? 'off')
}

/** The same choice for the terminals of a Bun server; only `leave` takes a host off it. Arm64 and Macs keep them on Node. */
export function linuxServerTerminalSelection(target: NodeRuntimeTarget): LinuxServerSelection {
  return switchFor(target) === 'linux-server' ? (selectTerminals?.() ?? 'off') : 'off'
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
  select = (helper) => {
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
}
