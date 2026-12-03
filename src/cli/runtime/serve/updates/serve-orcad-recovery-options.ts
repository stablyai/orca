/** The host options a supervisor uses for its own profile, and how it undoes an uncommitted cutover. */
import { join } from 'node:path'
import type { OrcadIncumbentRecoveryOptions } from '../../../../main/managed-server/activation/orcad-incumbent-recovery'
import type { OrcadSlotOptions } from '../../../../main/managed-server/activation/orcad-recovery-slot'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import {
  acquireProfileStateMaintenance,
  initOrcadHeldFenceTokenFile,
  ORCAD_HELD_FENCE_TOKENS_FILE_NAME,
  stopRecordedOrcadCandidate
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { SERVE_CHILD_KILL_AFTER_MS } from './serve-orcad-candidate-launch'

type SupervisedProfile = {
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  userDataPath: string
}

export function supervisedOrcadSlotOptions(options: SupervisedProfile): OrcadSlotOptions {
  return {
    conn: options.conn,
    host: options.host,
    remoteHome: options.userDataPath,
    userDataDir: options.userDataPath,
    nodePath: process.execPath,
    bindHost: '127.0.0.1',
    port: 0
  }
}

/**
 * How a supervisor undoes a cutover. Only an uncommitted one is ever undone, and its candidate took
 * no client request and no agent hook, so the snapshot may replace what it wrote while starting.
 * The replacement holds the profile's maintenance admission: no other server can be admitted during it.
 */
export function supervisedOrcadRecoveryOptions(
  options: SupervisedProfile
): OrcadIncumbentRecoveryOptions {
  return {
    ...supervisedOrcadSlotOptions(options),
    skipIncumbentLaunch: true,
    acceptChangedState: true,
    stopForegroundCandidate: (candidate) =>
      stopRecordedOrcadCandidate(candidate, SERVE_CHILD_KILL_AFTER_MS),
    holdExclusiveState: async (run) => {
      const maintenance = acquireProfileStateMaintenance(options.userDataPath)
      try {
        return await run()
      } finally {
        maintenance.release()
      }
    }
  }
}

/** Lets the next supervisor prove a killed one's fence is ownerless after three missed heartbeats (about three minutes), instead of the 20-minute stale window. */
export function rememberSupervisorFenceTokens(userDataPath: string): void {
  initOrcadHeldFenceTokenFile(join(userDataPath, ORCAD_HELD_FENCE_TOKENS_FILE_NAME))
}
