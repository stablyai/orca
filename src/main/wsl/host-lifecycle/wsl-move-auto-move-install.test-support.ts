import { WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT } from '../../../shared/wsl-move/wsl-move-rollout-stage'
import { wslMoveAutoMoveBucket } from './wsl-move-auto-move-policy'

/** An install id whose Stage 2 bucket the predicate accepts; a sentinel when none in range does. */
export function installWithBucket(accept: (bucket: number) => boolean): string {
  for (let index = 0; index < 10_000; index++) {
    const id = `install-${index}`
    if (accept(wslMoveAutoMoveBucket(id)!)) {
      return id
    }
  }
  return 'no-install-in-range'
}

/** An install the code's rollout doesn't reach. The rollout ships at 100, so a test using this
 *  must mock WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT below that. */
export const INSTALL_OUTSIDE_CODE_ROLLOUT = installWithBucket(
  (bucket) => bucket >= WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT
)

/** A launch of a packaged build: the code's rollout reaches only those. */
export const PACKAGED = { isPackaged: true } as const
