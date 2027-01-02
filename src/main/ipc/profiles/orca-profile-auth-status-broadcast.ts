import { allowsPublicFeed } from '../../announcements/announcement-access'
import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import {
  ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL,
  type OrcaCloudSignInProgress
} from '#shared/orca-profiles/orca-profiles'
import {
  getActiveAgentCliPolicy,
  getActiveCloudFlags,
  getActiveManagedAuthGate,
  getActiveManagedOfflineGraceExpiryAt,
  getActiveTeamCapabilities,
  onTeamCapabilitiesInvalidated
} from '../../orca-profiles/cloud-auth/active-team-capabilities'

export function broadcastOrcaProfileAuthStatusChanged(): void {
  broadcastToAllWindows(ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL)
}

const MAX_TIMEOUT_MS = 2_147_483_647

export function broadcastTeamPolicyChanges(): () => void {
  const snapshot = (): string => {
    const team = getActiveTeamCapabilities()
    const gate = getActiveManagedAuthGate()
    return JSON.stringify([
      getActiveAgentCliPolicy(),
      allowsPublicFeed(),
      team?.teamPolicy,
      // A personal account's too: a renewed sign-in can change them, and nothing else tells the windows.
      getActiveCloudFlags(),
      team?.receivedAt,
      team?.refreshedAtSource,
      gate?.blocked,
      gate?.reason
    ])
  }
  let previous = snapshot()
  let graceTimer: ReturnType<typeof setTimeout> | undefined

  const scheduleGraceExpiryCheck = (): void => {
    clearTimeout(graceTimer)
    graceTimer = undefined
    const expiryAt = getActiveManagedOfflineGraceExpiryAt()
    if (expiryAt === undefined) {
      return
    }
    const delayMs = Math.min(Math.max(expiryAt - Date.now() + 1_000, 1_000), MAX_TIMEOUT_MS)
    graceTimer = setTimeout(() => {
      graceTimer = undefined
      const next = snapshot()
      if (next !== previous) {
        previous = next
        broadcastOrcaProfileAuthStatusChanged()
      }
      scheduleGraceExpiryCheck()
    }, delayMs)
    graceTimer.unref?.()
  }

  const stop = onTeamCapabilitiesInvalidated(() => {
    const next = snapshot()
    if (next !== previous) {
      previous = next
      broadcastOrcaProfileAuthStatusChanged()
    }
    scheduleGraceExpiryCheck()
  })
  scheduleGraceExpiryCheck()
  return () => {
    stop()
    clearTimeout(graceTimer)
  }
}

export function broadcastOrcaProfileSignInProgressChanged(
  progress: OrcaCloudSignInProgress | null
): void {
  broadcastToAllWindows(ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL, progress)
}
