/**
 * Whether this install purges finished moves' retained local rows this run (slice 9e). Launch
 * records the code's percent (released builds, open gate, no block); each purge pass decides by
 * the install's Stage 2 bucket, so a rollout reaches the same installs Stage 2 reaches first. A
 * backend core never notes a launch, so it never purges: like bridge-offline and Stage 2, the purge
 * stays with main until backend-owner mode hands those over. Deciding it never touches a distro (E9).
 */
import { wslMoveAutoMovesBridgeProjects } from '../../../shared/wsl-move/wsl-move-rollout-stage'
import { wslMoveAutoMoveBucket, wslMoveAutoMovesBucket } from './wsl-move-auto-move-policy'

let launchPercent = 0

export function noteWslMovedRowPurgeAtLaunch(percent: number): void {
  launchPercent = percent
}

/** Inside its rollout and, as bridge-offline, inside Stage 2 as it stands now. */
export function wslMovedRowPurgeOn(installId: string | undefined): boolean {
  const bucket = wslMoveAutoMoveBucket(installId)
  return (
    launchPercent > 0 &&
    wslMoveAutoMovesBridgeProjects(launchPercent, bucket) &&
    wslMoveAutoMovesBucket(bucket)
  )
}
