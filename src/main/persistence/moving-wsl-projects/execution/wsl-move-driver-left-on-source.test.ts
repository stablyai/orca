import { describe, expect, it } from 'vitest'
import type { WslMoveResult } from '../../../../shared/wsl-move/wsl-move-driver-types'
import { withWslMoveLeftOnSource } from './wsl-move-driver-left-on-source'
import type { WslMovePrepared } from './wsl-move-driver-plan'

const refused = [{ kind: 'repo' as const, id: 'app', reason: 'host-path-conflict' as const }]
const dropped = [{ kind: 'repo' as const, id: 'w', name: 'w' }]
const moved: WslMoveResult = {
  outcome: 'moved',
  migrationId: 'm1',
  phase: 'retained',
  reloadRequired: true
}

function prepared(
  left: typeof refused | [],
  droppedForDrives?: typeof dropped
): Pick<WslMovePrepared, 'plan' | 'droppedForDrives'> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the helper reads.
  return { plan: { refused: left }, droppedForDrives } as unknown as Pick<
    WslMovePrepared,
    'plan' | 'droppedForDrives'
  >
}

describe('what a run that reached the host left on this computer', () => {
  it('rides on a moved result, with the drive-dropped projects', () => {
    expect(withWslMoveLeftOnSource(moved, prepared(refused, dropped))).toEqual({
      ...moved,
      droppedForMappedDrives: dropped,
      refused
    })
  })

  it('rides on a move that waits for the host', () => {
    const waiting: WslMoveResult = {
      outcome: 'waiting-for-host',
      migrationId: 'm1',
      detail: 'unreachable'
    }
    expect(withWslMoveLeftOnSource(waiting, prepared(refused))).toEqual({ ...waiting, refused })
  })

  it('adds nothing when the plan left nothing, or the move was put back', () => {
    expect(withWslMoveLeftOnSource(moved, prepared([]))).toEqual(moved)
    const reset: WslMoveResult = { outcome: 'reset', migrationId: 'm1', detail: 'x' }
    expect(withWslMoveLeftOnSource(reset, prepared(refused))).toEqual(reset)
  })
})
