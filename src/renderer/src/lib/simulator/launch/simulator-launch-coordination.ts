import type { EmulatorStreamInfo } from '@/components/emulator-pane/session/emulator-pane-types'

export const EMULATOR_MANUAL_LAUNCH_STARTED_EVENT = 'orca:emulator-launch-started'
export const EMULATOR_MANUAL_LAUNCH_FAILED_EVENT = 'orca:emulator-launch-failed'

const manualLaunchesByWorktree = new Set<string>()
type PrelaunchedSimulatorSession = {
  info: EmulatorStreamInfo
  rememberedAt: number
}

// Expire unconsumed handoffs so removed workspace IDs cannot retain stale stream URLs.
const PRELAUNCHED_SIMULATOR_SESSION_TTL_MS = 30_000
const PRELAUNCHED_SIMULATOR_SESSION_MAX = 16
const prelaunchedSessionsByWorktree = new Map<string, PrelaunchedSimulatorSession>()

function prunePrelaunchedSimulatorSessions(now = performance.now()): void {
  for (const [worktreeId, entry] of prelaunchedSessionsByWorktree) {
    if (now - entry.rememberedAt >= PRELAUNCHED_SIMULATOR_SESSION_TTL_MS) {
      prelaunchedSessionsByWorktree.delete(worktreeId)
    }
  }
  while (prelaunchedSessionsByWorktree.size > PRELAUNCHED_SIMULATOR_SESSION_MAX) {
    const oldest = prelaunchedSessionsByWorktree.keys().next().value
    if (oldest === undefined) {
      return
    }
    prelaunchedSessionsByWorktree.delete(oldest)
  }
}

const deviceChoicesByWorktree = new Set<string>()

/** The next emulator pane here asks for a device instead of starting the default one. */
export function requestSimulatorDeviceChoice(worktreeId: string): void {
  deviceChoicesByWorktree.add(worktreeId)
}

export function isSimulatorDeviceChoiceRequested(worktreeId: string): boolean {
  return deviceChoicesByWorktree.has(worktreeId)
}

export function clearSimulatorDeviceChoice(worktreeId: string): void {
  deviceChoicesByWorktree.delete(worktreeId)
}

export function beginManualSimulatorLaunch(worktreeId: string): void {
  manualLaunchesByWorktree.add(worktreeId)
}

export function finishManualSimulatorLaunch(worktreeId: string): void {
  manualLaunchesByWorktree.delete(worktreeId)
}

export function isManualSimulatorLaunchPending(worktreeId: string): boolean {
  return manualLaunchesByWorktree.has(worktreeId)
}

export function rememberPrelaunchedSimulatorSession(
  worktreeId: string,
  info: EmulatorStreamInfo | undefined
): void {
  if (!info?.streamUrl && !info?.wsUrl) {
    return
  }
  // Measure elapsed age monotonically so clock corrections cannot revive stale streams or discard fresh handoffs.
  const rememberedAt = performance.now()
  prelaunchedSessionsByWorktree.delete(worktreeId)
  prelaunchedSessionsByWorktree.set(worktreeId, {
    info,
    rememberedAt
  })
  prunePrelaunchedSimulatorSessions(rememberedAt)
}

export function consumePrelaunchedSimulatorSession(worktreeId: string): EmulatorStreamInfo | null {
  prunePrelaunchedSimulatorSessions()
  const info = prelaunchedSessionsByWorktree.get(worktreeId)?.info ?? null
  prelaunchedSessionsByWorktree.delete(worktreeId)
  return info
}

export function dispatchManualSimulatorLaunchStarted(worktreeId: string): void {
  dispatchManualSimulatorLaunchEvent(EMULATOR_MANUAL_LAUNCH_STARTED_EVENT, { worktreeId })
}

export function dispatchManualSimulatorLaunchFailed(worktreeId: string, message: string): void {
  dispatchManualSimulatorLaunchEvent(EMULATOR_MANUAL_LAUNCH_FAILED_EVENT, {
    worktreeId,
    message
  })
}

function dispatchManualSimulatorLaunchEvent(
  type: string,
  detail: { worktreeId: string; message?: string }
): void {
  if (typeof window === 'undefined') {
    return
  }
  window.setTimeout(() => window.dispatchEvent(new CustomEvent(type, { detail })), 0)
}
