import {
  wslDistroStoppedMessage,
  wslDistroUnverifiableMessage
} from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { deferUntilWslDistroRunning, readWslDistroRunningState } from './wsl-background-distro-gate'
import { broadcastWslDistroRunning } from './wsl-distro-running-broadcast'

let rereadOwnUsage: ((distro: string) => void) | null = null

/** The desktop's own usage lanes, re-read once a distro that refused them runs. */
export function setStoppedWslUsageReread(reread: (distro: string) => void): void {
  rereadOwnUsage = reread
}

/** Why a usage read must leave `distro` alone, or null while it runs; a refused one is re-read once it does. */
export async function stoppedWslUsageReason(
  distro: string,
  options: { startedAfter?: number } = {}
): Promise<string | null> {
  const state = await readWslDistroRunningState(distro, options)
  if (state === 'running') {
    return null
  }
  // No poll of its own: any list that sees the distro run ends the wait.
  deferUntilWslDistroRunning(distro, 'usage-read', () => {
    rereadOwnUsage?.(distro)
    broadcastWslDistroRunning(distro)
  })
  return state === 'stopped'
    ? wslDistroStoppedMessage(distro, false)
    : wslDistroUnverifiableMessage(distro)
}
