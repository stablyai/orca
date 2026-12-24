import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  assertWslUncPathRunning,
  guardWslUncPathAccess
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { localGitOptionsForTarget, type RuntimeGitTarget } from './runtime-git-command-target'

/**
 * Paired phone, web and CLI clients poll Git followers no user is looking at; a stopped distro
 * refuses them (E9), as the desktop IPC twin does. The refusal reaches every client version as a
 * plain `runtime_error` carrying its message.
 */
export async function assertRuntimeReadWslDistroRunning(
  target: { worktree: { path: string }; executionHostId: ExecutionHostId },
  wslDistro?: string | null
): Promise<void> {
  if (target.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return
  }
  await assertWslUncPathRunning(target.worktree.path, wslDistro)
}

/**
 * Runs a client's Git read of `target` unless its WSL distro is stopped (E9). `wake` marks a user
 * act (opening the view, Retry) that may start it.
 */
export function readRuntimeGitUnlessWslStopped<T>(
  target: RuntimeGitTarget,
  read: () => Promise<T>,
  wake = false
): Promise<T> {
  if (target.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return read()
  }
  return guardWslUncPathAccess(target.worktree.path, read, {
    wake,
    wslDistro: localGitOptionsForTarget(target).wslDistro
  })
}
