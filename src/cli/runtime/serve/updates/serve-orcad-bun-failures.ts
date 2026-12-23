/** Records a supervised Bun server's failures and offers its Node partner in its place. */
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  orcadRuntimePairOf,
  type OrcadBunFailure,
  type OrcadRuntimeFallbackState
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import type { OrcadPendingActivationIntent } from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import {
  computeRemoteInstallDir,
  noteOrcadBunFailure,
  ORCAD_INSTALL_MODEL,
  readRemoteOrcadBuildHash
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import type { RemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { writePendingOrcadActivationIntent } from './serve-orcad-pending-intent'

export type RejectedOrcadCandidate = { intent: OrcadPendingActivationIntent; reason: string }

type SupervisedBunFailures = {
  note: (
    version: string,
    failure: OrcadBunFailure
  ) => Promise<{ state: OrcadRuntimeFallbackState; leavesBun: boolean } | null>
  requestNodeCandidate: (rejected: RejectedOrcadCandidate) => Promise<boolean>
  /** This run's verdict, only while a full disk keeps it from being saved. */
  unsavedVerdict: () => OrcadRuntimeFallbackState['failed']
}

export function trackSupervisedBunFailures(options: {
  userDataPath: string
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  log: (line: string) => void
}): SupervisedBunFailures {
  const { userDataPath, conn, host, log } = options
  let unsaved: OrcadRuntimeFallbackState | null = null

  const note = async (
    version: string,
    failure: OrcadBunFailure
  ): Promise<{ state: OrcadRuntimeFallbackState; leavesBun: boolean } | null> => {
    let saved = true
    try {
      const noted = await noteOrcadBunFailure(
        { conn, host, remoteHome: userDataPath },
        version,
        failure,
        (error) => {
          saved = false
          log(`[serve] Could not save the server's runtime choice: ${errorMessage(error)}`)
        },
        unsaved
      )
      unsaved = saved ? null : (noted?.state ?? unsaved)
      if (noted?.leavesBun) {
        log(`[serve] Bun server ${version} failed on this host: ${failure.reason}`)
      }
      return noted
    } catch (error) {
      log(`[serve] Could not read the server's runtime choice: ${errorMessage(error)}`)
      return null
    }
  }

  /** The update itself is still wanted, so the same version's Node build is tried before the old one restarts. */
  const requestNodeCandidate = async (rejected: RejectedOrcadCandidate): Promise<boolean> => {
    const { intent, reason } = rejected
    const noted = await note(intent.candidateVersion, { kind: 'conclusive', reason })
    const pair = noted && orcadRuntimePairOf(noted.state, intent.candidateVersion)
    if (!pair) {
      return false
    }
    try {
      const nodeDir = computeRemoteInstallDir(ORCAD_INSTALL_MODEL, userDataPath, pair.node)
      const buildHash = await readRemoteOrcadBuildHash({ conn, host }, nodeDir)
      await writePendingOrcadActivationIntent(userDataPath, {
        ...intent,
        candidateVersion: pair.node,
        buildHash
      })
      return true
    } catch (error) {
      log(`[serve] Node server ${pair.node} could not be tried: ${errorMessage(error)}`)
      return false
    }
  }

  return { note, requestNodeCandidate, unsavedVerdict: () => unsaved?.failed ?? null }
}
