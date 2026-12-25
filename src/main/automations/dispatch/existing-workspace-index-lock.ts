import { access } from 'node:fs/promises'
import * as path from 'node:path'
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '../../../shared/automations/history/automation-run-failure-copy'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { resolveGitDir } from '../../git/source-control/resolve-git-dir'
import { waitForIndexLockRelease } from '../../git/source-control/status/status-index-lock-wait'
import type { Store } from '../../persistence/loading-store/store'
import { wslMoveRepoBackoff } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'

const INDEX_LOCK_PROBE_TIMEOUT_MS = 2_000
const INDEX_LOCK_WAIT_BUDGET_MS = 2_000

type RaceResult<T> = { ok: true; value: T } | { ok: false; aborted: boolean }

async function raceAbortAndTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RaceResult<T>> {
  if (signal?.aborted) {
    void work.catch(() => {})
    return { ok: false, aborted: true }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await new Promise<RaceResult<T>>((resolve) => {
      let settled = false
      const finish = (result: RaceResult<T>): void => {
        if (settled) {
          return
        }
        settled = true
        resolve(result)
      }
      onAbort = () => finish({ ok: false, aborted: true })
      signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => finish({ ok: false, aborted: Boolean(signal?.aborted) }), timeoutMs)
      timer.unref?.()
      work.then(
        (value) => finish({ ok: true, value }),
        () => finish({ ok: false, aborted: Boolean(signal?.aborted) })
      )
    })
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
    if (onAbort) {
      signal?.removeEventListener('abort', onAbort)
    }
  }
}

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

async function lockExists(lockPath: string): Promise<boolean> {
  try {
    await access(lockPath)
    return true
  } catch {
    return false
  }
}

export async function describeExistingWorkspaceIndexLockRefusal(
  store: Store,
  automation: Automation,
  target: AutomationRunTargetResult,
  options: { signal?: AbortSignal } = {}
): Promise<AutomationRunFailure | null> {
  if (
    options.signal?.aborted ||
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
  const gitDir = await raceAbortAndTimeout(
    resolveGitDir(worktreePath, { wslDistro }),
    INDEX_LOCK_PROBE_TIMEOUT_MS,
    options.signal
  )
  if (!gitDir.ok) {
    return null
  }
  const lockPath = path.join(gitDir.value, 'index.lock')
  const initialCheck = await raceAbortAndTimeout(
    lockExists(lockPath),
    INDEX_LOCK_PROBE_TIMEOUT_MS,
    options.signal
  )
  if (!initialCheck.ok || !initialCheck.value) {
    return null
  }
  const waitController = new AbortController()
  const abortWait = (): void => {
    if (!waitController.signal.aborted) {
      waitController.abort()
    }
  }
  const onAbort = (): void => abortWait()
  options.signal?.addEventListener('abort', onAbort, { once: true })
  let waitTimer: ReturnType<typeof setTimeout> | undefined
  try {
    waitTimer = setTimeout(abortWait, INDEX_LOCK_WAIT_BUDGET_MS)
    waitTimer.unref?.()
    const waited = await raceAbortAndTimeout(
      waitForIndexLockRelease(worktreePath, { wslDistro, signal: waitController.signal }),
      INDEX_LOCK_WAIT_BUDGET_MS,
      options.signal
    )
    if (!waited.ok) {
      return null
    }
  } finally {
    if (waitTimer) {
      clearTimeout(waitTimer)
    }
    options.signal?.removeEventListener('abort', onAbort)
  }
  const finalCheck = await raceAbortAndTimeout(
    lockExists(lockPath),
    INDEX_LOCK_PROBE_TIMEOUT_MS,
    options.signal
  )
  return finalCheck.ok && finalCheck.value ? automationRunFailure('gitIndexLocked') : null
}
