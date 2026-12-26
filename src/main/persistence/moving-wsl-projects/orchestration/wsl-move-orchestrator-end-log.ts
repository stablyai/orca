import type { WslMoveResult } from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveOrchestratorTimerDelay } from './wsl-move-orchestrator-transitions'

/** Codes only: a result's texts can hold paths and names. */
export function logWslMoveNotMoved(
  result: WslMoveResult & { paused?: boolean },
  next: WslMoveOrchestratorRecord,
  now: number
): void {
  if (result.outcome === 'moved') {
    return
  }
  const refused = result.outcome === 'refused' ? result : undefined
  const code = refused?.code ?? ('errorCode' in result ? result.errorCode : undefined)
  const blockers = refused?.blockers?.map(({ kind }) => kind).join('+')
  const delay = wslMoveOrchestratorTimerDelay(next, now)
  console.warn(
    `[wsl-move] Orca's move ended without moving: ${result.outcome}, code ${code ?? 'none'}` +
      `, pause reason ${refused?.pauseReason ?? 'none'}, busy ${blockers || 'none'}` +
      `, paused ${result.paused === true}, now ${next.state.kind}` +
      `, next try ${delay === null ? 'on the next wake' : `in ${Math.round(delay / 1000)} s`}`
  )
}
