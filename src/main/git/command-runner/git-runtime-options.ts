import { addWslEnvKeys } from '../../../shared/shell/wsl/wsl-env'
import type { GitAdmissionTier } from '../../../shared/rpc-contract/source-control/git-admission-tier-params'

export type GitRuntimeOptions = {
  wslDistro?: string
  signal?: AbortSignal
  admissionTier?: GitAdmissionTier
  observeChildTermination?: (terminated: Promise<void>, writes: boolean) => void
}

export function gitOptionsForWorktree(
  cwd: string,
  options: GitRuntimeOptions = {}
): GitRuntimeOptions & { cwd: string } {
  return {
    cwd,
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {}),
    ...(options.observeChildTermination
      ? { observeChildTermination: options.observeChildTermination }
      : {})
  }
}

/** Explicit read callers may use shell-free WSL without relying on argv classification. */
export function gitReadOptionsForWorktree(
  cwd: string,
  options: GitRuntimeOptions = {}
): {
  cwd: string
  wslDistro?: string
  signal?: AbortSignal
  admissionTier?: GitAdmissionTier
  preferWslDirectGit: true
} {
  return { ...gitOptionsForWorktree(cwd, options), preferWslDirectGit: true }
}

/** 让本机和 WSL 内的 Git 记录同一次操作的标识。 */
export function reflogActionEnv(reflogAction: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_REFLOG_ACTION: reflogAction }
  if (process.platform === 'win32') {
    addWslEnvKeys(env, ['GIT_REFLOG_ACTION'])
  }
  return env
}
