import {
  isCloudSessionRefreshInFlight,
  refreshAfterRejectedAccessToken
} from '../cloud-session/profile-cloud-session-refresh'
import { getActiveOrcaSignIn } from './active-team-capabilities'
import { getOrcaCloudAuthConfig } from './profile-cloud-auth-config'
import { OrcaCloudRequestError, refreshOrcaCloudCapabilities } from './profile-cloud-client'

/**
 * Asks auth about `signInId` if it is the active sign-in, and signs out if auth ended it. Until auth
 * itself refuses, this costs no disk, so a link that is wrong, repeated or offline can't add any.
 */
export async function confirmCloudSignInEnded(
  userDataPath: string,
  signInId: string
): Promise<void> {
  const auth = getOrcaCloudAuthConfig()
  // Twice at most: a rotation answered just before the end leaves one more token to ask about.
  for (let asked = 0; auth.configured && asked < 2; asked++) {
    const active = getActiveOrcaSignIn(userDataPath, signInId)
    if (!active) {
      return
    }
    const { profile, session } = active
    try {
      // The answer is dropped: a live sign-in is neither saved nor reported.
      await refreshOrcaCloudCapabilities(auth.config, session)
      return
    } catch (error) {
      // Only auth's own answer counts; a proxy's 401 says nothing about the sign-in.
      if (!(error instanceof OrcaCloudRequestError) || error.errorCode !== 'invalid_token') {
        throw error
      }
    }
    const latest = getActiveOrcaSignIn(userDataPath, signInId)?.session
    // Another sign-in took its place meanwhile, and this refusal is not about that one.
    if (!latest) {
      return
    }
    if (latest.refreshToken !== session.refreshToken) {
      continue
    }
    const rotating = isCloudSessionRefreshInFlight(profile.id, userDataPath, session)
    await refreshAfterRejectedAccessToken(auth.config, { profile }, userDataPath, session)
    if (!rotating) {
      return
    }
  }
}
