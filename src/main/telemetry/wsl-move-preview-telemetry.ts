/** One `wsl_move` row when a move's preview fails; repeats of the same failure add none. */
import type { WslMoveInitiator } from '../../shared/wsl-move/wsl-move-cutover'
import type { WslMovePreview } from '../../shared/wsl-move/wsl-move-driver-types'
import { wslMoveErrorCode } from '../../shared/wsl-move/wsl-move-error-code'
import { wslMoveResetReason } from './wsl-move-reset-reason'
import { durationBucket, trackWslMove } from './wsl-move-telemetry'

// Why: Orca's own move previews again for as long as it fails, so only a changed reason is news.
const lastFailure = new Map<string, string>()

export async function runTrackedWslMovePreview(
  distro: string,
  initiator: WslMoveInitiator,
  run: () => Promise<WslMovePreview>
): Promise<WslMovePreview> {
  const key = `${initiator}:${distro}`
  const startedAt = performance.now()
  try {
    const preview = await run()
    lastFailure.delete(`auto:${distro}`)
    lastFailure.delete(`user:${distro}`)
    return preview
  } catch (error) {
    const reason = wslMoveResetReason(
      error instanceof Error ? error.message : String(error),
      wslMoveErrorCode(error)
    )
    if (lastFailure.get(key) !== reason) {
      lastFailure.set(key, reason)
      trackWslMove({
        outcome: 'preview_failed',
        refusal: 'none',
        phase: 'none',
        reset_reason: reason,
        duration_bucket: durationBucket(performance.now() - startedAt),
        bytes_bucket: '0',
        initiator
      })
    }
    throw error
  }
}
