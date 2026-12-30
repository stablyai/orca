import type { WslMoveCutover } from '#shared/wsl-move/wsl-move-cutover'
import { wslMoveChangedPart } from '../manifest-scope/wsl-move-manifest-changed-part'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import { WslMoveStop } from './wsl-move-driver-exit-recheck'
import { refusal } from './wsl-move-driver-plan-export'

/** Stops the move when the export under the fence is not the one it journaled. */
export function stopIfWslMoveChanged(
  { manifest, manifestSha256, automationsToReenable = [] }: WslMoveCutover,
  again: ReturnType<WslMoveDriverDeps['exportManifest']>
): void {
  // State the payload leaves out (left-behind items, automations on here) is outside the digest.
  if (
    again.manifest.manifestSha256 === manifestSha256 &&
    again.blockers.length === 0 &&
    JSON.stringify(again.automationsToReenable) === JSON.stringify(automationsToReenable)
  ) {
    return
  }
  const { part, fields } = wslMoveChangedPart(
    { payload: manifest.payload, automationsToReenable },
    { payload: again.manifest.payload, automationsToReenable: again.automationsToReenable }
  )
  console.warn(
    `[wsl-move] Saved state changed while the projects were paused (${part}):`,
    fields.join(', ') || `${again.blockers.length} items that can't move`
  )
  throw new WslMoveStop(
    'wsl_move_scope_changed',
    refusal('wsl_move_scope_changed', { changedPart: part })
  )
}
