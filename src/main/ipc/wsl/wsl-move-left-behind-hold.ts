/** Projects a move leaves on the bridge have no way back while it is offline, so they keep it online. */
import {
  WSL_MOVE_LEFT_REASON_VALUES,
  type WslMoveLeftReason
} from '#shared/remote-runtime/wsl-hosts/wsl-bridge-hold-reason'
import type { WslMovePreview, WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslMoveScopeRefusal } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-scope'
import {
  noteWslMoveFinished,
  noteWslMoveLeftBehind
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

/** `whole`: the user picked no projects, so a result that leaves none proves none is left. */
export function notingLeftBehind<T extends WslMovePreview | WslMoveResult>(
  distro: string,
  result: T,
  whole = true
): T {
  const refused = 'refused' in result ? (result.refused ?? []) : []
  const left = refused.filter(({ reason }) => !NEVER_HOLDS.has(reason))
  const ended =
    result.outcome === 'moved' ||
    (result.outcome === 'refused' && result.code === 'wsl_move_nothing_new')
  if (left.length > 0) {
    void noteWslMoveLeftBehind(distro, [...new Set(left.map(({ reason }) => leftReason(reason)))])
  } else if (ended && whole) {
    void noteWslMoveFinished(distro)
  }
  return result
}
