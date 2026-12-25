import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import type { WslMoveNewHostFailure } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveNewHostRelease } from '../cutover-recovery/wsl-move-new-host-release'

export type WslMoveNewHostRefusal =
  | { unreachable: true }
  | { error: string }
  | { failed: WslMoveNewHostFailure }
  | { unsavedText: string[] }

const FAILURES: Record<string, WslMoveNewHostFailure> = {
  folders_unreadable: 'folders-unreadable',
  registry_unreadable: 'registry-unreadable',
  move_running: 'move-running'
}

/** What the offer says after the user's Move could not use the new host; never nothing. */
export function newHostRefusal(
  release: Exclude<WslMoveNewHostRelease, { kind: 'held' | 'released' }>
): WslMoveNewHostRefusal {
  if (release.kind === 'unreachable') {
    return { unreachable: true }
  }
  if (release.kind === 'unsaved-text') {
    return { unsavedText: release.files }
  }
  // Truncated: a connect error can carry a long remote detail, cut between code points.
  const detail = release.kind === 'connect-failed' ? release.message : release.detail
  const failed = release.kind === 'failed' ? FAILURES[release.detail] : undefined
  return failed ? { failed } : { error: sliceAtCodeUnitLimit(detail, 2_000) }
}
