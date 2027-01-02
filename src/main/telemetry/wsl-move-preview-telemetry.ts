/** One `wsl_move` row when a move's preview fails; the same failure adds none until Orca restarts. */
import type { WslMoveInitiator } from '#shared/wsl-move/wsl-move-cutover'
import { errorMessage } from '#shared/errors/error-message'
import type { WslMovePreview } from '#shared/wsl-move/wsl-move-driver-types'
import { wslMoveErrorCode } from '#shared/wsl-move/wsl-move-error-code'
import { wslMoveHostDropDetails } from '../persistence/moving-wsl-projects/execution/wsl-move-host-drop'
import { WslMoveWindowUnavailableError } from '../persistence/moving-wsl-projects/orchestration/wsl-move-window-unavailable-error'
import { wslMoveResetReason } from './wsl-move-reset-reason'
import { durationBucket, trackWslMove, wslMoveHostDropProps } from './wsl-move-telemetry'

// Why: Orca's own move previews again for as long as it fails, and may alternate between reasons.
const reported = new Set<string>()

export async function runTrackedWslMovePreview(
  distro: string,
  initiator: WslMoveInitiator,
  run: () => Promise<WslMovePreview>
): Promise<WslMovePreview> {
  const startedAt = performance.now()
  try {
    return await run()
  } catch (error) {
    const reason = wslMoveResetReason(errorMessage(error), wslMoveErrorCode(error))
    const drop = wslMoveHostDropProps(reason, wslMoveHostDropDetails(distro, error), 'preview')
    const windowCase = error instanceof WslMoveWindowUnavailableError ? error.windowCase : undefined
    const key = `${initiator}:${reason}:${drop.host_drop ?? windowCase ?? ''}:${distro}`
    if (!reported.has(key)) {
      reported.add(key)
      trackWslMove({
        outcome: 'preview_failed',
        refusal: 'none',
        phase: 'none',
        reset_reason: reason,
        ...drop,
        ...(windowCase ? { window_case: windowCase } : {}),
        duration_bucket: durationBucket(performance.now() - startedAt),
        bytes_bucket: '0',
        initiator
      })
    }
    throw error
  }
}
