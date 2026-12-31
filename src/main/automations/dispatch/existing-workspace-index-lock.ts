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

async function indexLockPersists(
  { path: folder, wslDistro }: AutomationRunPlace,
  signal: AbortSignal
): Promise<boolean> {
  // A folder workspace can sit inside a checkout.
  const checkout = await findEnclosingGitDir(folder, { wslDistro })
  if (!checkout) {
    return false
  }
  const lockPath = path.join(checkout.gitDir, 'index.lock')
  if (!(await pathExists(lockPath))) {
    return false
  }
  await waitForIndexLockRelease(checkout.worktreeRoot, { wslDistro, signal })
  return pathExists(lockPath)
}

export async function describeExistingWorkspaceIndexLockRefusal(
  store: Store,
  automation: Automation,
  target: AutomationRunTargetResult,
  signal: AbortSignal
): Promise<AutomationRunFailure | null> {
  if (
    automation.workspaceMode !== 'existing' ||
    !target.ok ||
    !('repo' in target) ||
    wslMoveRepoBackoff(target.repo)
  ) {
    return null
  }
  const [place] = automationRunPlaces(store, automation, target)
  const locked =
    place !== undefined &&
    (await withTimeout(indexLockPersists(place, signal), INDEX_LOCK_CHECK_LIMIT_MS, false))
  return locked ? automationRunFailure('gitIndexLocked') : null
}
