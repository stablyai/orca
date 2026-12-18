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

/** An install the code's rollout doesn't reach, whatever percent it ships at (below 100), so
 *  tests of what a policy decides don't break when the rollout widens. */
export const INSTALL_OUTSIDE_CODE_ROLLOUT = installWithBucket(
  (bucket) => bucket >= WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT
)

/** A launch of a packaged build: the code's rollout reaches only those. */
export const PACKAGED = { isPackaged: true } as const
