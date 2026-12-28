import { parseWslPath } from '../wsl/filesystem/unc-path-access'
import { resolveWslGuestPaths } from '../wsl/filesystem/wsl-guest-drive-path'
import { getSetupPathEnv } from './setup-hook-env-vars'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'

export type HookRuntimeTarget = {
  wslDistro?: string | null
}

export function getHookRuntimeTarget(
  projectRuntime?: ProjectExecutionRuntimeResolution | HookRuntimeTarget
): HookRuntimeTarget | undefined {
  if (!projectRuntime) {
    return undefined
  }

  if ('status' in projectRuntime) {
    if (projectRuntime.status === 'repair-required') {
      return projectRuntime.repair.preferredRuntime.kind === 'wsl'
        ? { wslDistro: projectRuntime.repair.preferredRuntime.distro }
        : undefined
    }
    return projectRuntime.runtime.kind === 'wsl'
      ? { wslDistro: projectRuntime.runtime.distro }
      : undefined
  }

  return projectRuntime.wslDistro ? { wslDistro: projectRuntime.wslDistro } : undefined
}

export function getHookWslContext(
  cwd: string,
  runtimeTarget?: HookRuntimeTarget
): { distro: string } | null {
  const distro = parseWslPath(cwd)?.distro ?? runtimeTarget?.wslDistro?.trim()
  return distro ? { distro } : null
}

/** Resolve the cwd or runner and its environment against the same live drive mounts. */
export async function resolveWslHookPaths(
  distro: string,
  path: string,
  env: Record<string, string>
): Promise<{ path: string; env: Record<string, string> }> {
  // A group hook can run in the parent while its workspace names a child.
  const paths = [path, env.ORCA_ROOT_PATH, env.ORCA_WORKTREE_PATH]
  if (env.ORCA_WSL_CLI_DIR) {
    paths.push(env.ORCA_WSL_CLI_DIR, env.ORCA_USER_DATA_PATH)
  }
  const [guestPath, root, workspace, cliDir, userData] = await resolveWslGuestPaths(distro, paths)
  return {
    path: guestPath,
    env: {
      ...env,
      ...getSetupPathEnv(root, workspace),
      ...(cliDir ? { ORCA_WSL_CLI_DIR: cliDir, ORCA_USER_DATA_PATH: userData } : {})
    }
  }
}
