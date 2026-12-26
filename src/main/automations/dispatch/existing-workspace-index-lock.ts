import * as path from 'node:path'
import type { Automation } from '#shared/automations/automation-definition'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '#shared/automations/history/automation-run-failure-copy'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { resolveGitDir } from '../../git/source-control/resolve-git-dir'
import {
  pathExists,
  waitForIndexLockRelease
} from '../../git/source-control/status/status-index-lock-wait'
import type { Store } from '../../persistence/loading-store/store'
import { wslMoveRepoBackoff } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'

// Covers the shared lock wait (up to 1 s) and a slow disk; past it the run launches unchecked.
const INDEX_LOCK_CHECK_LIMIT_MS = 3_000

function resolveExistingWorkspacePath(
  store: Pick<Store, 'getFolderWorkspaces'>,
  workspaceId: string
): string | null {
  const bare = normalizeWorkspaceSessionKeyToWorkspaceId(workspaceId)
  const scope = parseWorkspaceKey(bare)
  if (scope?.type === 'folder') {
    return (
      store.getFolderWorkspaces().find((entry) => entry.id === scope.folderWorkspaceId)
        ?.folderPath ?? null
    )
  }
  return splitWorktreeIdForFilesystem(bare)?.worktreePath ?? null
}

async function indexLockPersists(
  worktreePath: string,
  options: { wslDistro?: string; signal: AbortSignal }
): Promise<boolean> {
  const lockPath = path.join(await resolveGitDir(worktreePath, options), 'index.lock')
  if (!(await pathExists(lockPath))) {
    return false
  }
  await waitForIndexLockRelease(worktreePath, options)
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
    !automation.workspaceId ||
    !target.ok ||
    !('repo' in target)
  ) {
    return null
  }
  if (
    automation.executionTargetType === 'ssh' ||
    Boolean(target.repo.connectionId) ||
    parseExecutionHostId(getRepoExecutionHostId(target.repo))?.kind === 'runtime' ||
    wslMoveRepoBackoff(target.repo)
  ) {
    return null
  }
  const worktreePath = resolveExistingWorkspacePath(store, automation.workspaceId)
  if (!worktreePath) {
    return null
  }
  let wslDistro: string | undefined
  try {
    wslDistro = getLocalProjectWorktreeGitOptions(store, target.repo).wslDistro
  } catch {
    // Same fallback as describeStoppedWslDistroRefusal when runtime lookup needs repair.
  }
  const locked = await withTimeout(
    indexLockPersists(worktreePath, { wslDistro, signal }),
    INDEX_LOCK_CHECK_LIMIT_MS,
    false
  )
  return locked ? automationRunFailure('gitIndexLocked') : null
}
