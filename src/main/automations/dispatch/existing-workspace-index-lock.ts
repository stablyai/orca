import { stat } from 'node:fs/promises'
import * as path from 'node:path'
import type { Automation } from '#shared/automations/automation-definition'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '#shared/automations/history/automation-run-failure-copy'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { findEnclosingGitDir } from '../../git/source-control/resolve-git-dir'
import {
  pathExists,
  waitForIndexLockRelease
} from '../../git/source-control/status/status-index-lock-wait'
import type { Store } from '../../persistence/loading-store/store'
import { wslMoveRepoBackoff } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'
import { automationRunPlaces, type AutomationRunPlace } from './automation-run-place'

// Covers the shared lock wait (up to 1 s) and a slow disk; past it the run launches unchecked.
const INDEX_LOCK_CHECK_LIMIT_MS = 3_000
// Git writes the lock in seconds; one this old was left by a killed Git, and waiting never clears it.
const ABANDONED_INDEX_LOCK_MS = 10 * 60_000

async function indexLockPersists({
  path: folder,
  wslDistro
}: AutomationRunPlace): Promise<boolean> {
  // A folder workspace can sit inside a checkout.
  const checkout = await findEnclosingGitDir(folder, { wslDistro })
  if (!checkout) {
    return false
  }
  const lockPath = path.join(checkout.gitDir, 'index.lock')
  const lock = await stat(lockPath).catch(() => null)
  if (!lock || Date.now() - lock.mtimeMs > ABANDONED_INDEX_LOCK_MS) {
    return false
  }
  await waitForIndexLockRelease(checkout.worktreeRoot, { wslDistro })
  return pathExists(lockPath)
}

/** Where an existing workspace on this computer keeps its lock; null when the check does not apply. */
export function existingWorkspaceLockPlace(
  store: Store,
  automation: Automation,
  target: AutomationRunTargetResult
): AutomationRunPlace | null {
  if (
    automation.workspaceMode !== 'existing' ||
    !target.ok ||
    !('repo' in target) ||
    wslMoveRepoBackoff(target.repo)
  ) {
    return null
  }
  return automationRunPlaces(store, automation, target)[0] ?? null
}

export async function describeIndexLockRefusal(
  place: AutomationRunPlace
): Promise<AutomationRunFailure | null> {
  const locked = await withTimeout(indexLockPersists(place), INDEX_LOCK_CHECK_LIMIT_MS, false)
  return locked ? automationRunFailure('gitIndexLocked') : null
}
