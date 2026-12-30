import { delimiter } from 'node:path'
import { getLaunchPath } from '../../shell-environment/launch-path'
import { isLegacyTerminalShimPathEntry } from '../shell-startup/legacy-terminal-shim-dir'
import { resolvePathEnvKey } from '../environment/windows-path-segment-merge'
import { removeOwnAppImageMountFromPath } from '../shell-startup/appimage-terminal-env'
import { createWindowsAppPathSnapshot } from '../environment/windows-app-path'

const DEFAULT_POSIX_LAUNCH_PATH = '/usr/bin:/bin'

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

/**
 * Restore the pre-seeding launcher PATH for POSIX login shells (#17446).
 * Keeps caller-composed PATHs and prefixes prepended onto Orca's seeded PATH.
 */
export function restoreLauncherInheritedPath(
  baseEnv: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform === 'win32') {
    return
  }
  const cleanLaunchPath =
    removeOwnAppImageMountFromPath(getLaunchPath()?.value ?? '') || DEFAULT_POSIX_LAUNCH_PATH
  const currentPath = baseEnv.PATH
  if (currentPath === undefined) {
    baseEnv.PATH = cleanLaunchPath
    return
  }
  const seededPath = process.env.PATH ?? ''
  const sanitizedSeededPath = removeOwnAppImageMountFromPath(seededPath)
  const seededCandidates =
    sanitizedSeededPath && sanitizedSeededPath !== seededPath
      ? [seededPath, sanitizedSeededPath]
      : seededPath
        ? [seededPath]
        : []
  for (const candidate of seededCandidates) {
    if (currentPath === candidate) {
      baseEnv.PATH = cleanLaunchPath
      return
    }
    const seededSuffix = `:${candidate}`
    if (currentPath.endsWith(seededSuffix)) {
      const prefix = currentPath.slice(0, -seededSuffix.length)
      baseEnv.PATH = prefix ? `${prefix}:${cleanLaunchPath}` : cleanLaunchPath
      return
    }
  }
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
    delete env[key]
  }
}
