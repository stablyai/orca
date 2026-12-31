/** Why a bridge into a distro last failed: the client's socket only sees a connection that ended. */
import type { WslMoveHostDrop } from '#shared/wsl-move/wsl-move-host-drop'

export type WslOrcadBridgeDrop = Extract<
  WslMoveHostDrop,
  | 'closed_by_orca'
  | 'distro_stopped'
  | 'distro_unverified'
  | 'running_check_slow'
  | 'bridge_start_failed'
  | 'bridge_killed'
  | 'server_not_listening'
>

// Above a socket's connect limit plus the state read that a failed copy makes before it gives up.
const RECENT_MS = 30_000
// A check this long uses up most of the client's connect limit.
const SLOW_CHECK_MS = 8_000

const lastDrops = new Map<string, { drop: WslOrcadBridgeDrop; at: number }>()
const runningChecks = new Map<string, Set<number>>()

function distroKey(distro: string): string {
  return distro.trim().toLowerCase()
}

export function noteWslOrcadBridgeDrop(distro: string, drop: WslOrcadBridgeDrop): void {
  lastDrops.set(distroKey(distro), { drop, at: performance.now() })
}

/** Runs a dial's check that the distro runs, noting one that takes too long for its client. */
export async function timeWslOrcadRunningCheck(
  distro: string,
  check: () => Promise<void>
): Promise<void> {
  const key = distroKey(distro)
  const checks = runningChecks.get(key) ?? new Set<number>()
  runningChecks.set(key, checks)
  const startedAt = performance.now()
  checks.add(startedAt)
  try {
    await check()
    if (performance.now() - startedAt >= SLOW_CHECK_MS) {
      noteWslOrcadBridgeDrop(distro, 'running_check_slow')
    }
  } finally {
    checks.delete(startedAt)
  }
}

export function recentWslOrcadBridgeDrop(distro: string): WslOrcadBridgeDrop | null {
  const key = distroKey(distro)
  const now = performance.now()
  if (Array.from(runningChecks.get(key) ?? []).some((at) => now - at >= SLOW_CHECK_MS)) {
    return 'running_check_slow'
  }
  const last = lastDrops.get(key)
  return last && now - last.at <= RECENT_MS ? last.drop : null
}
