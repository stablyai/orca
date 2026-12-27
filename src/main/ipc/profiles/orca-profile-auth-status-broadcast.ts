import { BrowserWindow } from 'electron'
import {
  ORCA_ACCOUNT_AVATAR_LIFECYCLE_CHANNEL,
  ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL,
  type OrcaCloudSignInProgress
} from '../../../shared/orca-profiles/orca-profiles'
import type { OrcaAccountAvatarLifecycle } from '#shared/orca-profiles/orca-account-avatar-lifecycle'
import {
  getActiveAgentCliPolicy,
  getActiveManagedAuthGate,
  getActiveManagedOfflineGraceExpiryAt,
  getActiveTeamCapabilities,
  onTeamCapabilitiesInvalidated
} from '../../orca-profiles/cloud-auth/active-team-capabilities'

function broadcast(channel: string, ...args: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(channel, ...args)
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
}

export function broadcastOrcaProfileAuthStatusChanged(): void {
  broadcast(ORCA_PROFILE_AUTH_STATUS_CHANGED_CHANNEL)
}

export function broadcastOrcaAccountAvatarLifecycle(event: OrcaAccountAvatarLifecycle): void {
  broadcast(ORCA_ACCOUNT_AVATAR_LIFECYCLE_CHANNEL, event)
}

const MAX_TIMEOUT_MS = 2_147_483_647

export function broadcastTeamPolicyChanges(): void {
  const snapshot = (): string => {
    const team = getActiveTeamCapabilities()
    const gate = getActiveManagedAuthGate()
    return JSON.stringify([
      getActiveAgentCliPolicy(),
      team?.teamPolicy,
      team?.flags,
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

  onTeamCapabilitiesInvalidated(() => {
    const next = snapshot()
    if (next !== previous) {
      previous = next
      broadcastOrcaProfileAuthStatusChanged()
    }
    scheduleGraceExpiryCheck()
  })
  scheduleGraceExpiryCheck()
}

export function broadcastOrcaProfileSignInProgressChanged(
  progress: OrcaCloudSignInProgress | null
): void {
  broadcast(ORCA_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL, progress)
}
