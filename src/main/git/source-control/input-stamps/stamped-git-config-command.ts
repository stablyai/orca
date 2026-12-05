import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { wslDistroForCommand } from '../../../../shared/file-access/wsl-paths'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import {
  readGitConfigEnvironment,
  type GitConfigEnvironment
} from './stamped-git-config-environment'

const UNSUPPORTED_SCOPE_RETRY_MS = 5 * 60_000
const unsupportedScopeUntil = new BoundedMap<string, number>({ maxEntries: 16 })

/** True where Node cannot stamp what Git reads: WSL Git uses the distro's files, not the host's. */
export function runsGitInWsl(worktreePath: string, options: GitRuntimeOptions): boolean {
  const routed = routeLocalGitOptions(gitReadOptionsForWorktree(worktreePath, options))
  return Boolean(routed.wslDistro || wslDistroForCommand(worktreePath))
}

export function canReadForEnvironment(
  worktreePath: string,
  options: GitRuntimeOptions,
  environment: GitConfigEnvironment
): boolean {
  return (
    !runsGitInWsl(worktreePath, options) &&
    readGitConfigEnvironment(worktreePath, process.env, process.platform)?.key === environment.key
  )
}

export function canRequestConfigScope(environment: GitConfigEnvironment): boolean {
  return performance.now() >= (unsupportedScopeUntil.get(environment.executableKey) ?? 0)
}

export async function readConfigList(
  worktreePath: string,
  options: GitRuntimeOptions,
  environment: GitConfigEnvironment
): Promise<{ stdout: string; scoped: boolean } | null> {
  if (!canReadForEnvironment(worktreePath, options, environment)) {
    return null
  }
  const gitOptions = {
    ...gitReadOptionsForWorktree(worktreePath, options),
    env: { ...process.env },
    preserveWindowsPath: true as const
  }
  if (canRequestConfigScope(environment)) {
    try {
      const { stdout } = await gitExecFileAsync(
        ['config', '--list', '--show-origin', '--show-scope', '-z'],
        gitOptions
      )
      return { stdout, scoped: true }
    } catch (error) {
      // Git 2.25 rejects this option before reading config. Other failures must not trigger a retry.
      if (
        !error ||
        typeof error !== 'object' ||
        !('code' in error) ||
        error.code !== 129 ||
        !('stderr' in error) ||
        typeof error.stderr !== 'string' ||
        !/^error: unknown option `show-scope'\r?(?:\n|$)/.test(error.stderr)
      ) {
        return null
      }
      if (!canReadForEnvironment(worktreePath, options, environment)) {
        return null
      }
      unsupportedScopeUntil.set(
        environment.executableKey,
        performance.now() + UNSUPPORTED_SCOPE_RETRY_MS
      )
    }
  }
  try {
    const { stdout } = await gitExecFileAsync(
      ['config', '--list', '--show-origin', '-z'],
      gitOptions
    )
    return { stdout, scoped: false }
  } catch {
    return null
  }
}
