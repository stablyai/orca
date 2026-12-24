import { errorMessage } from '#shared/errors/error-message'
import type { HostComputerUse } from '../../../shared/orchestration/hosts/host-fleet-role-contract'

/** The host owner's opt-in: work its coordinator places here may drive this desktop. */
export const OFFER_COMPUTER_USE_SETTING = 'fleetOfferComputerUse'

// status.get runs on every facts probe; the permission helper is far slower than that.
const CACHE_MS = 30_000
let cached: { at: number; value: HostComputerUse } | null = null

function offered(settings: unknown): boolean {
  return (
    typeof settings === 'object' &&
    settings !== null &&
    OFFER_COMPUTER_USE_SETTING in settings &&
    settings[OFFER_COMPUTER_USE_SETTING] === true
  )
}

async function probeAvailability(): Promise<HostComputerUse> {
  if (process.platform !== 'darwin') {
    return { state: 'unavailable', reason: `not supported on ${process.platform} yet` }
  }
  try {
    const { assertTeamAllowsComputerUse } = await import('../../computer/computer-team-policy')
    assertTeamAllowsComputerUse()
    const { computerUsePermissionStatusGate } =
      await import('../../computer/macos-permissions/macos-computer-use-permission-status-gate')
    const status = await computerUsePermissionStatusGate.read()
    if (status.helperUnavailableReason) {
      return { state: 'unavailable', reason: status.helperUnavailableReason }
    }
    if (status.sessionLocked) {
      return { state: 'unavailable', reason: 'the desktop session is locked' }
    }
    const missing = status.permissions.filter((p) => p.status !== 'granted').map((p) => p.id)
    return missing.length > 0
      ? { state: 'unavailable', reason: `${missing.join(' and ')} permission not granted` }
      : { state: 'ready', reason: null }
  } catch (error) {
    return { state: 'unavailable', reason: errorMessage(error) }
  }
}

/** The next reading asks again (the owner just changed the offer). */
export function forgetComputerUseReading(): void {
  cached = null
}

/** What this Orca offers its coordinator for computer use: off unless its owner turned it on. */
export async function readOwnComputerUse(
  readSettings: () => unknown,
  nowMs: number = Date.now()
): Promise<HostComputerUse> {
  let settings: unknown = null
  try {
    settings = readSettings()
  } catch {
    settings = null
  }
  if (!offered(settings)) {
    return { state: 'off', reason: null }
  }
  if (cached && nowMs - cached.at < CACHE_MS) {
    return cached.value
  }
  const value = await probeAvailability()
  cached = { at: nowMs, value }
  return value
}
