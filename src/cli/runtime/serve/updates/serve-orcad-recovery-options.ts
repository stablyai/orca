/** The host options a supervisor uses for its own profile, and how it undoes an uncommitted cutover. */
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { OrcadCandidateProcess } from '../../../../main/managed-server/activation/orcad-foreground-candidate-process'
import type { OrcadIncumbentRecoveryOptions } from '../../../../main/managed-server/activation/orcad-incumbent-recovery'
import type { OrcadSlotOptions } from '../../../../main/managed-server/activation/orcad-recovery-slot'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import {
  acquireProfileStateMaintenance,
  initOrcadHeldFenceTokenFile,
  ORCAD_HELD_FENCE_TOKENS_FILE_NAME,
  orcadCandidateWasLastOwner,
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
 * no client request and no agent hook, so the snapshot may replace what it wrote while starting,
 * but only while that candidate is provably the last owner the profile had; otherwise changed state
 * keeps the fence. The replacement holds the profile's maintenance admission: no server is admitted during it.
 */
export function supervisedOrcadRecoveryOptions(
  options: SupervisedProfile
): OrcadIncumbentRecoveryOptions {
  return {
    ...supervisedOrcadSlotOptions(options),
    skipIncumbentLaunch: true,
    changedOnlyByCandidate: (candidate) =>
      orcadCandidateWasLastOwner(options.userDataPath, candidate),
    stopForegroundCandidate: (candidate) =>
      stopRecordedOrcadCandidate(candidate, SERVE_CHILD_KILL_AFTER_MS),
    holdExclusiveState: async (run) => {
      const reservation = reserveSupervisedProfileState(options.userDataPath)
      try {
        return await run()
      } finally {
        reservation.release()
      }
    }
  }
}

/** How often the supervisor looks for the candidate's lock before it lets other servers in again. */
const RESERVATION_POLL_MS = 50

/** Admits no server to the profile until released; throws while one is running. */
export function reserveSupervisedProfileState(userDataPath: string): {
  release(): void
  /** Hands the profile to that candidate without a gap: released only once its instance lock names it. */
  releaseOnceOwnedBy(candidate: OrcadCandidateProcess): void
} {
  let maintenance: { release(): void } | null = acquireProfileStateMaintenance(userDataPath)
  // Never throws: a reservation that cannot be removed stays held, keeps every server out, and is retried by the next release.
  const release = (): void => {
    try {
      maintenance?.release()
      maintenance = null
    } catch (error) {
      process.stderr.write(
        `[serve] The profile reservation could not be released yet: ${errorMessage(error)}\n`
      )
    }
  }
  const releaseOnceOwnedBy = async (candidate: OrcadCandidateProcess): Promise<void> => {
    while (maintenance && !(await orcadCandidateWasLastOwner(userDataPath, candidate))) {
      await delay(RESERVATION_POLL_MS)
    }
    release()
  }
  return { release, releaseOnceOwnedBy: (candidate) => void releaseOnceOwnedBy(candidate) }
}

/** Lets the next supervisor prove a killed one's fence is ownerless after three missed heartbeats (about three minutes), instead of the 20-minute stale window. */
export function rememberSupervisorFenceTokens(userDataPath: string): void {
  initOrcadHeldFenceTokenFile(join(userDataPath, ORCAD_HELD_FENCE_TOKENS_FILE_NAME))
}
