import { readWslHostDeployments } from '../../../shared/remote-runtime/host-store/runtime-environment-registry'
import { isWslHostsInternalGateOpen } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import {
  wslHostsPolicyAutoMove,
  wslHostsPolicyBridgeOffline,
  wslHostsPolicyDecidesAutoMove,
  wslHostsPolicyMovedProjects,
  wslHostsPolicyState,
  type WslHostsPolicy
} from '../../../shared/remote-runtime/wsl-hosts/wsl-hosts-policy'
import { listWslMoveCutovers } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import { configureWslHostsGate } from './wsl-host-gate'
import { readCachedWslHostsPolicy } from './wsl-hosts-policy-live-update'
import { noteWslMoveAutoMoveAtLaunch, noteWslMoveAutoMoveLive } from './wsl-move-auto-move-policy'
import { wslMoveAutoMoveQaOverride } from './wsl-move-auto-move-qa-override'
import { noteWslBridgeOffline } from './wsl-bridge-offline'
import { wslBridgeOfflineQaOverride } from './wsl-bridge-offline-qa-override'

/** Reads the policy only with the internal gate open, and saved work only once it is closed. */
export async function configureWslHostsGateFromDisk(
  userDataPath: string,
  appVersion: string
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
  // Stage 2 stays off unless the launch opened the gate. Then the code's rollout applies, unless a
  // cached policy decides it: that one waits for this run's download to confirm it (see
  // wsl-move-auto-move-policy).
  const gateOpen = isWslHostsInternalGateOpen(process.env)
  let autoMove: ReturnType<typeof wslHostsPolicyAutoMove> = false
  let fromCode = false
  let blocked = false
  let bridgeOffline = false
  try {
    const policy = readPolicy()
    blocked = wslHostsPolicyState(policy) === 'block'
    autoMove = gateOpen && wslHostsPolicyAutoMove(policy)
    fromCode = gateOpen && !wslHostsPolicyDecidesAutoMove(policy)
    bridgeOffline = gateOpen && wslHostsPolicyBridgeOffline(policy)
  } catch {
    // An unreadable cache is off: it can't say whether it blocks.
  }
  noteWslMoveAutoMoveAtLaunch(autoMove, fromCode)
  // The bridge's end state: the cache alone decides it for the run (a block keeps it, see the
  // policy); a prerelease QA override stands in for it, but never past a closed gate.
  const qaOffline = gateOpen ? wslBridgeOfflineQaOverride(process.env, appVersion) : null
  noteWslBridgeOffline(qaOffline ?? bridgeOffline)
  // QA on a prerelease: the override stands in for the cache and this run's download, but never
  // past a closed gate or a block.
  const qa = gateOpen && !blocked ? wslMoveAutoMoveQaOverride(process.env, appVersion) : null
  if (qa !== null) {
    noteWslMoveAutoMoveAtLaunch(qa)
    noteWslMoveAutoMoveLive(qa)
  }
}
