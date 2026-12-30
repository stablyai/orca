/** Projects a move leaves on the bridge have no way back while it is offline, so they keep it online. */
import {
  WSL_MOVE_LEFT_REASON_VALUES,
  type WslMoveLeftReason
} from '#shared/remote-runtime/wsl-hosts/wsl-bridge-hold-reason'
import type { WslMovePreview, WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import { wslMovePathConflictsWith } from '#shared/wsl-move/wsl-move-unverifiable-reason'
import { wslMoveCheckThrough } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-outcome'
import type { WslMoveNewHostRelease } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-new-host-release'
import type { WslMoveScopeRefusal } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-scope'
import {
  noteWslMoveFinished,
  noteWslMoveGivenBack,
  noteWslMoveLeftBehind,
  noteWslMoveOpenWorkGone,
  noteWslMoveReady
} from '../../wsl/host-lifecycle/wsl-host-setup-failures'

/** A missing folder loses nothing offline, a Windows drive opens at its own path, and the last isn't here. */
const NEVER_HOLDS: ReadonlySet<string> = new Set<WslMoveScopeRefusal>([
  'folder-not-in-distro',
  'windows-drive',
  'not-local'
])

function leftReason(reason: string): WslMoveLeftReason {
  const code = `left_${reason.replaceAll('-', '_')}`
  return WSL_MOVE_LEFT_REASON_VALUES.find((known) => known === code) ?? 'left_other'
}

/** `whole`: the user picked no projects, so a result that leaves none proves none is left; else the project list tells. */
export function notingLeftBehind<T extends WslMovePreview | WslMoveResult>(
  distro: string,
  result: T,
  whole = true
): T {
  const isAll = whole && !('later' in result && result.later?.length)
  const refused = 'refused' in result ? (result.refused ?? []) : []
  const held = 'heldByHost' in result ? (result.heldByHost ?? []) : []
  const left = new Set([
    ...refused
      .filter(({ reason }) => !NEVER_HOLDS.has(reason))
      .map(({ reason }) => leftReason(reason)),
    ...held.map(() => 'left_held_by_host' as const)
  ])
  const ended =
    result.outcome === 'moved' ||
    (result.outcome === 'refused' && result.code === 'wsl_move_nothing_new')
  if (left.size > 0) {
    const conflictWith = wslMovePathConflictsWith(refused)
    void noteWslMoveLeftBehind(distro, [...left], { conflictWith }, isAll)
    if (result.outcome === 'moved' && isAll) {
      void noteWslMoveOpenWorkGone(distro)
    }
  } else if (ended) {
    void noteWslMoveFinished(distro, isAll)
  } else if (whole && wslMoveCheckThrough(result) === 'check') {
    void noteWslMoveReady(distro)
  }
  return result
}

/** Projects given back for a new host are on the bridge again; the next check or move ends this. */
export function notingGivenBack(
  distro: string,
  release: WslMoveNewHostRelease
): WslMoveNewHostRelease {
  if (release.kind === 'released') {
    void noteWslMoveGivenBack(distro)
  }
  return release
}
