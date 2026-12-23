import { getRuntimePathBasename } from '../../shared/file-access/cross-platform-path'
import { TERMINAL_GIT_CREDENTIAL_GUARD_POLICY_ENV } from '../../shared/shell/launch/terminal-git-credential-guard'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import { isFolderRepo } from '../../shared/repository/repo-kind'

/** The workspace a hook runs for; folder workspaces share one directory, so the path can't name them. */
export type HookWorkspaceIdentity = {
  worktreeId: string
  /** Names a folder workspace; a worktree's name is its directory's. */
  displayName?: string
  workspacePath?: string
}

// Only these values follow a companion checkout and need shell-specific path conversion.
export function getSetupPathEnv(rootPath: string, worktreePath: string): Record<string, string> {
  return {
    ORCA_ROOT_PATH: rootPath,
    ORCA_WORKTREE_PATH: worktreePath,
    CONDUCTOR_ROOT_PATH: rootPath,
    CONDUCTOR_WORKSPACE_PATH: worktreePath,
    SUPERSET_ROOT_PATH: rootPath,
    SUPERSET_WORKSPACE_PATH: worktreePath,
    GHOSTX_ROOT_PATH: rootPath
  }
}

export const SETUP_RUNNER_PATH_ENV_KEYS = Object.keys(getSetupPathEnv('', ''))

export function getSetupEnvVars(
  repo: Pick<WorkspaceHookOwner, 'path' | 'kind'>,
  worktreePath: string,
  identity?: HookWorkspaceIdentity,
  toShellPath: (path: string) => string = (path) => path
): Record<string, string> {
  worktreePath = identity?.workspacePath ?? worktreePath
  const workspaceName =
    identity?.displayName && isFolderRepo(repo)
      ? identity.displayName
      : getRuntimePathBasename(worktreePath)
  return {
    ...getSetupPathEnv(toShellPath(repo.path), toShellPath(worktreePath)),
    ORCA_WORKSPACE_NAME: workspaceName,
    CONDUCTOR_WORKSPACE_NAME: workspaceName,
    SUPERSET_WORKSPACE_NAME: workspaceName,
    // Same values a pane sets, so `orca worktree create` in the hook attaches to this workspace.
    ...(identity
      ? { ORCA_WORKSPACE_ID: identity.worktreeId, ORCA_WORKTREE_ID: identity.worktreeId }
      : {})
  }
}

export function getSetupRunnerEnvVars(
  repo: WorkspaceHookOwner,
  worktreePath: string,
  identity?: HookWorkspaceIdentity,
  toShellPath?: (path: string) => string
): Record<string, string> {
  return {
    ...getSetupEnvVars(repo, worktreePath, identity, toShellPath),
    // Unattended setup always needs credential protection, regardless of user opt-out.
    [TERMINAL_GIT_CREDENTIAL_GUARD_POLICY_ENV]: 'guard'
  }
}
