/**
 * Whether a distro is still the one its projects moved into. A rename keeps the GUID, so it is the
 * same distro. A new GUID under the old name is either a reinstall or a re-import of the same
 * files, which the registry cannot tell apart: only the user may move into it.
 */
import type { WslDistroRegistration } from '../../../wsl/discovery/wsl-distro-registry-id'
import type { WslMovedDistroVerdict } from '../orchestration/wsl-move-orchestrator-external-transitions'

/** A distro's newest finished move, and the ones before it, oldest first. */
export type WslMoveFinishedMove = {
  migrationId: string
  distroGuid?: string
  earlier?: { migrationId: string; distroGuid?: string }[]
}

/** The finished moves with the GUID the user's Move accepted standing for every one up to it. */
export function withAcceptedWslDistro(
  { earlier = [], ...newest }: WslMoveFinishedMove,
  accepted: { migrationId: string; distroGuid: string } | undefined
): WslMoveFinishedMove {
  const moves = [...earlier, newest]
  const last = moves.findIndex((move) => move.migrationId === accepted?.migrationId)
  const judged = moves.map((move, at) =>
    accepted && at <= last ? { ...move, distroGuid: accepted.distroGuid } : move
  )
  return wslMoveFinishedMoveOf(judged) ?? newest
}

/** Null when none finished; `moves` oldest first. */
export function wslMoveFinishedMoveOf(
  moves: readonly Omit<WslMoveFinishedMove, 'earlier'>[]
): WslMoveFinishedMove | null {
  const [newest, ...earlier] = moves
    .map(({ migrationId, distroGuid }) => ({ migrationId, ...(distroGuid ? { distroGuid } : {}) }))
    .toReversed()
  return newest
    ? { ...newest, ...(earlier.length > 0 ? { earlier: earlier.toReversed() } : {}) }
    : null
}

export function wslMovedDistroVerdict(
  registrations: readonly WslDistroRegistration[] | null,
  distro: string,
  distroGuids: readonly string[]
): WslMovedDistroVerdict {
  if (!registrations) {
    return 'unknown'
  }
  const name = distro.trim().toLowerCase()
  const guids = distroGuids.map((guid) => guid.trim().replace(/[{}]/g, '').toLowerCase())
  const byName = registrations.find((entry) => entry.distro.toLowerCase() === name)
  if (byName) {
    // Projects move by name, so the old distro under another name doesn't make this one its own.
    return guids.every((guid) => guid === byName.id) ? 'present' : 'replaced'
  }
  return registrations.some((entry) => guids.includes(entry.id)) ? 'present' : 'gone'
}
