import { delimiter } from 'node:path'
import { deleteEnvKey } from '../../../pty/environment/delete-env-key'
import { isLegacyTerminalShimPathEntry } from '../../../pty/shell-startup/legacy-terminal-shim-dir'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import { removeOwnAppImageMountFromPath } from '../../../pty/shell-startup/appimage-terminal-env'
import { createWindowsAppPathSnapshot } from '../../../pty/environment/windows-app-path'

export function createPtyHostBaseEnv(
  env: Record<string, string> = {},
  isWsl = false
): Record<string, string> {
  return createWindowsAppPathSnapshot(
    env,
    !isWsl &&
      process.platform === 'win32' &&
      !Object.keys(env).some((key) => key.toLowerCase() === 'path')
      ? process.env
      : {}
  )
}

export function readInheritedPath(
  baseEnv: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): string {
  const pathKey = resolvePathEnvKey(baseEnv, platform)
  // Daemon PTYs only strip the daemon's own mount, so main's must go before PATH is sent.
  return baseEnv[pathKey] ?? removeOwnAppImageMountFromPath(process.env[pathKey] ?? '')
}

export function firstPathEntry(pathValue: string | undefined): string | null {
  const first = pathValue?.split(delimiter).find((entry) => entry.trim().length > 0)
  return first ?? null
}

export function promoteAgentTeamsShimPath(
  env: Record<string, string> | undefined,
  requestedPath: string | undefined
): void {
  if (!env?.ORCA_AGENT_TEAMS_TEAM_ID) {
    return
  }
  const shimPath = firstPathEntry(requestedPath)
  // requestedPath predates cleanup; re-prepending a legacy entry would undo the scrub.
  if (!shimPath || isLegacyTerminalShimPathEntry(shimPath)) {
    return
  }
  const currentPathKey = env.PATH !== undefined || env.Path === undefined ? 'PATH' : 'Path'
  const currentPath = env[currentPathKey] ?? ''
  const remaining = currentPath
    .split(delimiter)
    .filter((entry) => entry.length > 0 && entry !== shimPath)
  // Agent Teams must resolve Orca's tmux shim before any real tmux, including after host prepends.
  env[currentPathKey] = [shimPath, ...remaining].join(delimiter)
}

export function deleteRequestedEnvKeys(
  env: Record<string, string> | undefined,
  keys: string[] | undefined
): void {
  if (!env || !keys) {
    return
  }
  for (const key of keys) {
    deleteEnvKey(env, key)
  }
}
