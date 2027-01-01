/**
 * What a run that reached the host left on this computer, said in its result: the projects its
 * plan refused, and those a mapped drive took out of the preview. An automatic move has no dialog
 * to list them, so the orchestrator's notice reads them from here.
 */
import type { WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslMovePrepared } from './wsl-move-driver-plan'

export function withWslMoveLeftOnSource(
  result: WslMoveResult,
  prepared: Pick<WslMovePrepared, 'plan' | 'droppedForDrives'>
): WslMoveResult {
  if (result.outcome !== 'moved' && result.outcome !== 'waiting-for-host') {
    return result
  }
  const { refused, heldByHost, later } = prepared.plan
  const left = {
    ...(refused.length > 0 ? { refused } : {}),
    ...(heldByHost.length > 0 ? { heldByHost } : {}),
    ...(later?.length ? { later } : {})
  }
  const { droppedForDrives } = prepared
  return result.outcome === 'moved' && droppedForDrives
    ? { ...result, droppedForMappedDrives: droppedForDrives, ...left }
    : { ...result, ...left }
}
