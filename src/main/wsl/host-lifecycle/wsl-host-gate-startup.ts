import { readWslHostDeployments } from '../../../shared/remote-runtime/host-store/runtime-environment-registry'
import { isWslHostsInternalGateOpen } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import {
  wslHostsPolicyAutoMove,
  wslHostsPolicyBridgeOfflineRollout,
  wslHostsPolicyDecidesAutoMove,
  wslHostsPolicyMovedProjects,
  wslHostsPolicyState,
  type WslHostsPolicy
} from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-policy'
import {
  WSL_BRIDGE_OFFLINE_DEFAULT_ROLLOUT_PERCENT,
  WSL_MOVED_ROW_PURGE_DEFAULT_ROLLOUT_PERCENT
} from '../../../shared/wsl-move/wsl-move-rollout-stage'
import { listWslMoveCutovers } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import type { WslBridgeStaysOnReason } from '#shared/remote-runtime/wsl-hosts/wsl-bridge-hold-reason'
import { configureWslHostsGate } from './wsl-host-gate'
import {
  readCachedWslHostsPolicy,
  wslHostsPolicyChannelForAppVersion
} from './wsl-hosts-policy-live-update'
import { noteWslMoveAutoMoveAtLaunch, noteWslMoveAutoMoveLive } from './wsl-move-auto-move-policy'
import { wslMoveAutoMoveQaOverride } from './wsl-move-auto-move-qa-override'
import { noteWslBridgeOfflineAtLaunch } from './wsl-bridge-offline-rollout'
import { wslBridgeOfflineQaOverride } from './wsl-bridge-offline-qa-override'
import { noteWslMovedRowPurgeAtLaunch } from './wsl-moved-row-purge-rollout'

/** A version a release carries: one with a channel, never a dev placeholder such as 0.0.0-dev. */
function isReleasedAppVersion(appVersion: string): boolean {
  return (
    wslHostsPolicyChannelForAppVersion(appVersion) !== null &&
    !/^0\.0\.0(?:[-+]|$)/.test(appVersion)
  )
}

/** Reads the policy only with the internal gate open, and saved work only once it is closed.
 *  `isPackaged`: the code's Stage 2 rollout reaches only packaged builds with a release channel
 *  (stable, rc, hourly, adhoc), never an unpackaged dev run or a version with no channel. */
export async function configureWslHostsGateFromDisk(
  userDataPath: string,
  appVersion: string,
  { isPackaged }: { isPackaged: boolean }
): Promise<void> {
  // One read serves both facts, so they can't disagree about a cache rewritten in between.
  let cached: { policy: WslHostsPolicy | null } | null = null
  const readPolicy = (): WslHostsPolicy | null =>
    (cached ??= { policy: readCachedWslHostsPolicy(userDataPath, appVersion) }).policy
  await configureWslHostsGate({
    hasSavedWslHost: async () =>
      (await readWslHostDeployments(userDataPath)).deployments.length > 0,
    // Any journal entry, committed or not: recovery must reset an in-flight move whose host is gone.
    hasWslMoveCutover: () => listWslMoveCutovers(userDataPath).length > 0,
    policy: () => wslHostsPolicyState(readPolicy()),
    movedProjects: () => wslHostsPolicyMovedProjects(readPolicy())
  })
  // Stage 2 stays off unless the launch opened the gate. Then the code's rollout applies on a
  // released build, unless a cached policy decides it: that one waits for this run's download to
  // confirm it (see wsl-move-auto-move-policy).
  const gateOpen = isWslHostsInternalGateOpen(process.env)
  const codeRollout = isPackaged && isReleasedAppVersion(appVersion)
  let autoMove: ReturnType<typeof wslHostsPolicyAutoMove> = false
  let fromCode = false
  let blocked = false
  let bridgeOffline = 0
  let bridgeStaysOn: WslBridgeStaysOnReason | null = gateOpen ? null : 'launch_variable'
  let stage2Misses: WslBridgeStaysOnReason = 'auto_moves_unreached'
  try {
    const policy = readPolicy()
    blocked = wslHostsPolicyState(policy) === 'block'
    const decides = wslHostsPolicyDecidesAutoMove(policy)
    autoMove = gateOpen && (decides || codeRollout) && wslHostsPolicyAutoMove(policy)
    fromCode = gateOpen && codeRollout && !decides
    // A policy that names it (or blocks) decides it; else the code's rollout, on a released build.
    const policyRollout = wslHostsPolicyBridgeOfflineRollout(policy)
    bridgeOffline = policyRollout ?? WSL_BRIDGE_OFFLINE_DEFAULT_ROLLOUT_PERCENT
    if (policyRollout === 0) {
      bridgeStaysOn ??= blocked ? 'policy_block' : 'policy_bridge_on'
    } else if (policyRollout === null && !codeRollout) {
      bridgeStaysOn ??= 'dev_build'
    }
    if (decides || !codeRollout) {
      stage2Misses = decides ? 'policy_auto_move' : 'dev_build'
    }
  } catch {
    // Defensive only: readCachedWslHostsPolicy reads a missing, unreadable or malformed cache as
    // no policy, so the code's rollout applies to it; nothing here is expected to throw.
  }
  noteWslMoveAutoMoveAtLaunch(autoMove, fromCode)
  // The bridge's end state, which can only turn off mid-run: the install's answer waits for the
  // store (see wsl-bridge-offline-rollout). A prerelease QA override stands in for it, but, as Stage 2's QA,
  // never past a closed gate or a block: a block is the fast way to bring the bridge back.
  const qaOffline =
    gateOpen && !blocked ? wslBridgeOfflineQaOverride(process.env, appVersion) : null
  // Released builds only, as Stage 2's code rollout; a block or a closed gate keeps every row.
  noteWslMovedRowPurgeAtLaunch(
    gateOpen && !blocked && codeRollout ? WSL_MOVED_ROW_PURGE_DEFAULT_ROLLOUT_PERCENT : 0
  )
  // QA on a prerelease: the override stands in for the cache and this run's download, but never
  // past a closed gate or a block.
  const qa = gateOpen && !blocked ? wslMoveAutoMoveQaOverride(process.env, appVersion) : null
  if (qa !== null) {
    noteWslMoveAutoMoveAtLaunch(qa)
    noteWslMoveAutoMoveLive(qa)
    stage2Misses = 'launch_variable'
  }
  noteWslBridgeOfflineAtLaunch(
    qaOffline !== null
      ? { qa: qaOffline }
      : bridgeStaysOn
        ? { staysOn: bridgeStaysOn }
        : { percent: bridgeOffline, stage2Misses }
  )
}

/** Main's launch: the app's own data path, version and packaging. */
export function configureWslHostsGateForApp(
  app: Pick<Electron.App, 'getPath' | 'getVersion' | 'isPackaged'>
): Promise<void> {
  return configureWslHostsGateFromDisk(app.getPath('userData'), app.getVersion(), app)
}
