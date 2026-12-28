import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import type { ActiveOrcaProfileState } from '../profile-index-store'
import {
  orcaCloudSessionKey,
  type OrcaCloudSession,
  type OrcaCloudSessionReadResult
} from './profile-cloud-session-store'
import { sessionMatchesCloudProfile } from './profile-cloud-session-identity'
import {
  isAmbiguousCloudRequestFailure,
  OrcaCloudRequestError,
  refreshOrcaCloudSession
} from '../cloud-auth/profile-cloud-client'
import type { OrcaCloudSessionExchangeResponse } from './profile-cloud-session-exchange'
import {
  AMBIGUOUS_REFRESH_REPLAY_DELAY_MS,
  forgetAmbiguousRefreshAttempt,
  recordAmbiguousRefreshAttempt
} from './profile-cloud-refresh-replay-guard'
import { knownHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'

export class StaleCloudSessionMutationError extends Error {
  constructor() {
    super('stale_cloud_session_mutation')
  }
}

export class CloudSessionGoneError extends Error {}

/** The session that replaced `session`, or null while `session` is still the stored one. */
export function replacementSession(
  { profile }: ActiveOrcaProfileState,
  session: OrcaCloudSession,
  current: OrcaCloudSessionReadResult
): OrcaCloudSession | null {
  if (current.status !== 'found') {
    throw new CloudSessionGoneError()
  }
  if (current.session.refreshToken === session.refreshToken) {
    return null
  }
  if (!profile.cloud || !sessionMatchesCloudProfile(current.session, profile.cloud)) {
    throw new StaleCloudSessionMutationError()
  }
  return current.session
}

export function refreshAttemptKey(
  profileId: string,
  userDataPath: string,
  session: OrcaCloudSession
): string {
  return `${orcaCloudSessionKey(profileId, userDataPath)}\0${session.refreshToken}`
}

type CloudSessionRefreshAttempt =
  | { status: 'refreshed'; response: OrcaCloudSessionExchangeResponse }
  | { status: 'rotated-elsewhere'; session: OrcaCloudSession }

export function isRetryableCloudRefreshRejection(error: unknown): boolean {
  return error instanceof OrcaCloudRequestError && error.statusCode >= 500
}

export async function attemptCloudSessionRefresh(
  key: string,
  config: OrcaCloudAuthConfig,
  userDataPath: string,
  session: OrcaCloudSession,
  readReplacement: () => OrcaCloudSession | null
): Promise<CloudSessionRefreshAttempt> {
  // The per-install id the connector token is minted for, as this process last read it (share-list
  // reads and sign-in load it first); without one there is no wake token.
  const machineId = knownHostInstallationId(userDataPath)
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await refreshOrcaCloudSession(config, session, machineId)
      forgetAmbiguousRefreshAttempt(key)
      return { status: 'refreshed', response }
    } catch (error) {
      const ambiguous = isAmbiguousCloudRequestFailure(error)
      if (ambiguous) {
        recordAmbiguousRefreshAttempt(key)
      }
      if (attempt > 0 || (!ambiguous && !isRetryableCloudRefreshRejection(error))) {
        throw error
      }
      // An unanswered attempt may have rotated the token; replay it once while the server's
      // rotation grace still returns the successor, instead of after the grace treats it as reuse.
      if (ambiguous) {
        await new Promise((resolve) => setTimeout(resolve, AMBIGUOUS_REFRESH_REPLAY_DELAY_MS))
      }
      // Reuse concurrent rotations instead of replaying the now-spent token.
      const replacement = readReplacement()
      if (replacement) {
        return { status: 'rotated-elsewhere', session: replacement }
      }
    }
  }
}
